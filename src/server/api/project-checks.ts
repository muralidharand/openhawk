import { Effect, Option, Predicate } from "effect";

import {
  MAX_TOKEN_BYTES,
  SECRET_KEY_MESSAGE,
  tokenProblem,
} from "../ingest/token-rule.ts";
import { compileRe2 } from "../lib/re2.ts";
import type { Check } from "./drf.ts";
import { fieldError, json, list, objectOrNull, text } from "./drf.ts";
import { isStorableFilter } from "./property-filters.ts";

const invalid = (attr: string, detail: string) =>
  Effect.fail(fieldError(attr, "invalid", detail));

const TOKEN_CHARACTERS = /^[\w-]+$/u;

export const projectToken: Check = (attr, value) =>
  Effect.flatMap(text({ max: MAX_TOKEN_BYTES })(attr, value), (token) => {
    if (typeof token !== "string") {
      return invalid(attr, "Not a valid string.");
    }
    const problem = tokenProblem(token);
    if (problem === "personal_api_key" || problem === "secret_key") {
      return invalid(attr, SECRET_KEY_MESSAGE);
    }
    if (problem === "too_long") {
      return invalid(
        attr,
        `A project token has at most ${MAX_TOKEN_BYTES} bytes.`,
      );
    }
    return problem === undefined && TOKEN_CHARACTERS.test(token)
      ? Effect.succeed(token)
      : invalid(
          attr,
          "A project token has only letters, digits, hyphens and underscores.",
        );
  });

export const RETENTION_PERIODS = ["30d", "90d", "6m", "1y", "5y"] as const;

export const RETENTION_DAYS: Readonly<Record<string, number>> = {
  "30d": 30,
  "90d": 90,
  "6m": 180,
  "1y": 365,
  "5y": 1825,
};

export const retentionPeriod = (days: number) =>
  RETENTION_PERIODS.findLast(
    (period) => (RETENTION_DAYS[period] ?? 0) <= days,
  ) ?? "30d";

export const DEFAULT_MODIFIERS: Readonly<Record<string, unknown>> = {
  bounceRateDurationSeconds: null,
  bounceRatePageViewMode: "count_pageviews",
  convertToProjectTimezone: true,
  cookielessTrafficIsRegular: null,
  customBotDefinitions: null,
  customChannelTypeRules: null,
  dataWarehouseEventsModifiers: null,
  debug: null,
  forceClickhouseDataSkippingIndexes: null,
  formatCsvAllowDoubleQuotes: null,
  ignoreUnreadColumnSkipIndexes: null,
  inCohortVia: "auto",
  inlineCohortCalculation: "auto",
  keepBotClassificationOutOfPrewhere: null,
  materializationMode: "legacy_null_as_null",
  materializeRepeatedCTEs: null,
  materializedColumnsOptimizationMode: null,
  mergeFederatedAggregateJoins: null,
  negatedPersonFiltersNotIn: null,
  optimizeCrossJoins: null,
  optimizeJoinedFilters: false,
  optimizeProjections: null,
  parserMode: null,
  personIdPushdown: null,
  personsArgMaxVersion: "auto",
  personsJoinMode: null,
  personsOnEventsMode: "person_id_override_properties_joined",
  propertyGroupsMode: null,
  pushDownPredicates: null,
  s3TableUseInvalidColumns: null,
  sessionFilterGlobalJoin: null,
  sessionIdPushdown: false,
  sessionPropertyPreAggregation: false,
  sessionTableVersion: "auto",
  sessionTimestampBufferMinutes: null,
  sessionsV2JoinMode: "uuid",
  timings: null,
  typeAwareCastSimplification: null,
  useMaterializedViews: true,
  useNewEventsSchema: false,
  usePreaggregatedIntermediateResults: null,
  usePreaggregatedTableTransforms: null,
  useWebAnalyticsPreAggregatedTables: null,
  webAnalyticsFirstPageviewFilters: null,
};

export const withoutBlanks =
  (check: Check): Check =>
  (attr, value) =>
    Effect.map(check(attr, value), (items) =>
      Array.isArray(items)
        ? items.filter((item) => item !== null && item !== "")
        : items,
    );

export const tags: Check = (attr, value) =>
  Effect.map(list(text({ max: 255 }))(attr, value), (items) =>
    Array.isArray(items)
      ? [...new Set(items.map((item) => String(item).toLowerCase()))].toSorted()
      : items,
  );

const MAX_ERRORS_TO_IGNORE = 300;

const pythonJsonLength = (items: readonly string[]) =>
  JSON.stringify(items).replaceAll(/[^\0-\u007F]/gu, (character) =>
    String.raw`\u0000`.repeat(character.length),
  ).length + Math.max(items.length - 1, 0);

const refused = (detail: string) => invalid("non_field_errors", detail);

export const errorsToIgnore: Check = (_attr, value) => {
  if (!Array.isArray(value)) {
    return refused(
      "Must provide a list for field: autocapture_exceptions_errors_to_ignore.",
    );
  }
  if (!value.every((item) => typeof item === "string")) {
    return refused(
      "Must provide a list of strings to field: autocapture_exceptions_errors_to_ignore.",
    );
  }
  return pythonJsonLength(value) > MAX_ERRORS_TO_IGNORE
    ? refused(
        "Field autocapture_exceptions_errors_to_ignore must be less than 300 characters. Complex config should be provided in posthog-js initialization.",
      )
    : Effect.succeed(value);
};

export const testAccountFilters: Check = (attr, value) =>
  Array.isArray(value) && value.every((item) => isStorableFilter(item))
    ? Effect.succeed(value)
    : json(false)(attr, value).pipe(
        Effect.andThen(
          invalid(attr, "Must provide an array of valid property filters."),
        ),
      );

const captureGroups = Option.liftThrowable((regex: string) =>
  compileRe2(regex).groupCount(),
);

export const pathCleaningFilters: Check = (attr, value) =>
  Effect.gen(function* pathRules() {
    if (value === null || value === false || value === "" || value === 0) {
      return value;
    }
    if (!Array.isArray(value)) {
      return yield* invalid(
        attr,
        "Must provide a list of path cleaning rules.",
      );
    }
    const rules: readonly unknown[] = value;
    for (const rule of rules.filter(
      (each): each is Readonly<Record<string, unknown>> =>
        Predicate.isObject(each) && !Array.isArray(each),
    )) {
      const { regex, alias } = rule;
      if (typeof regex !== "string" || regex === "") {
        return yield* invalid(
          attr,
          "A path cleaning rule needs a regex. Remove the rule or give it one.",
        );
      }
      const compiled = captureGroups(regex);
      if (Option.isNone(compiled)) {
        return yield* invalid(attr, `Invalid path cleaning regex '${regex}'.`);
      }
      const groups = compiled.value;
      const references = typeof alias === "string" ? alias : "";
      for (const reference of references.matchAll(
        /\\(?<escaped>\\)|\\(?<group>\d)/gu,
      )) {
        const group = Number(reference.groups?.["group"] ?? "0");
        if (group > groups) {
          return yield* invalid(
            attr,
            `The alias '${references}' references capture group \\${group}, but its regex has ${groups} capture group(s). Add the group to the regex or fix the reference.`,
          );
        }
      }
    }
    return rules;
  });

const MANAGED_CONVERSATIONS_SETTINGS = new Set([
  "widget_public_token",
  "slack_bot_token",
  "slack_team_id",
  "slack_enabled",
  "slack_scopes",
  "email_enabled",
  "teams_enabled",
  "teams_tenant_id",
  "teams_team_id",
  "teams_team_name",
  "teams_channel_id",
  "teams_channel_name",
  "teams_channels",
  "github_enabled",
  "github_integration_id",
  "github_repos",
]);

export const conversationsSettings: Check = (attr, value) =>
  Effect.map(
    objectOrNull("Conversation settings must be an object or null.")(
      attr,
      value,
    ),
    (checked) =>
      Predicate.isObject(checked)
        ? Object.fromEntries(
            Object.entries(checked).filter(
              ([key]) => !MANAGED_CONVERSATIONS_SETTINGS.has(key),
            ),
          )
        : checked,
  );

export const modifiers: Check = (attr, value) =>
  Effect.flatMap(objectOrNull()(attr, value), (checked) =>
    Predicate.isObject(checked) &&
    Object.keys(checked).some((key) => !Object.hasOwn(DEFAULT_MODIFIERS, key))
      ? invalid(attr, "Invalid modifier key.")
      : Effect.succeed(checked),
  );

export const accessControl: Check = (attr, value) =>
  value === null
    ? Effect.succeed(null)
    : invalid(
        attr,
        "The 'access_control' field has been deprecated and is no longer supported. Please use the new access control system instead. For more information, visit: https://posthog.com/docs/settings/access-control",
      );
