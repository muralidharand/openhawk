import { Effect, Predicate } from "effect";

import { hasFiltersPlaceholder } from "../hawkql/filters.ts";
import { invalidInput } from "./errors.ts";
import type { HogQLQuery, QueryBody } from "./request-bodies.ts";
import { SQL_DATE_FROM } from "./request-bodies.ts";
import {
  DATE_FIELDS,
  FILTER_FIELDS,
  HARMLESS_MODIFIERS,
  isFlag,
  SQL_FIELDS,
  wrongForm,
} from "./sql-setting-forms.ts";

const MATCHING_MODIFIERS: ReadonlyMap<string, readonly unknown[]> = new Map<
  string,
  readonly unknown[]
>([
  ["bounceRateDurationSeconds", [10]],
  ["bounceRatePageViewMode", ["count_pageviews"]],
  ["convertToProjectTimezone", [true]],
  ["dataWarehouseEventsModifiers", []],
  ["materializationMode", ["auto", "legacy_null_as_null", "disabled"]],
  [
    "personsOnEventsMode",
    [
      "disabled",
      "person_id_override_properties_on_events",
      "person_id_override_properties_joined",
    ],
  ],
  ["sessionTableVersion", ["auto", "v3"]],
  ["sessionTimestampBufferMinutes", [3 * 24 * 60]],
]);

const isSet = (value: unknown): boolean =>
  Predicate.isObject(value) || Array.isArray(value)
    ? Object.keys(value).length > 0
    : value !== undefined && value !== null && value !== "" && value !== false;

const changesAnswer = (name: string, value: unknown, timezone: string) => {
  if (
    Object.hasOwn(HARMLESS_MODIFIERS, name) ||
    (value === null && MATCHING_MODIFIERS.has(name)) ||
    (name === "dataWarehouseEventsModifiers" &&
      Array.isArray(value) &&
      value.length === 0)
  ) {
    return false;
  }
  if (
    name === "convertToProjectTimezone" &&
    timezone === "UTC" &&
    isFlag(value)
  ) {
    return false;
  }
  return !(MATCHING_MODIFIERS.get(name) ?? []).includes(value);
};

type Payload = typeof QueryBody.Type;
type FiltersOverride = NonNullable<Payload["filters_override"]>;

const isSql = (query: Payload["query"]): query is HogQLQuery =>
  query.kind === "HogQLQuery" || query.kind === "HawkQLQuery";

const readsFilters = ({ query }: HogQLQuery) =>
  Effect.try(() => hasFiltersPlaceholder(query)).pipe(
    Effect.orElseSucceed(() => false),
  );

const datesOf = (
  { date_from, date_to, explicitDate }: FiltersOverride,
  own:
    | {
        readonly date_from?: string | null;
        readonly explicitDate?: boolean | null;
      }
    | null
    | undefined,
) => {
  const from = own?.date_from ?? "all";
  return date_from === from
    ? {
        date_to,
        explicitDate:
          from !== "all" &&
          typeof explicitDate === "boolean" &&
          explicitDate !== (own?.explicitDate ?? false),
      }
    : { date_from, date_to };
};

const reaching = (override: FiltersOverride, query: Payload["query"]) => {
  const { date_from, date_to, properties, filterTestAccounts } = override;
  if (query.kind === "ErrorTrackingIssueEventsQuery") {
    return {};
  }
  if (query.kind === "EventsQuery") {
    return { date_from, date_to, properties };
  }
  if (query.kind === "TrendsQuery") {
    const { breakdown_filter, compareFilter, interval } = override;
    return {
      ...datesOf(override, query.dateRange),
      properties,
      filterTestAccounts,
      breakdown_filter,
      compareFilter,
      interval: interval === query.interval ? null : interval,
    };
  }
  return {
    ...datesOf(override, query.filters?.dateRange),
    properties,
    filterTestAccounts,
  };
};

const overrideProblem = (override: FiltersOverride, query: Payload["query"]) =>
  Effect.gen(function* () {
    const changes = Object.entries(reaching(override, query)).flatMap(
      ([name, value]) => (isSet(value) ? [name] : []),
    );
    return changes.length === 0 ||
      (isSql(query) && !(yield* readsFilters(query)))
      ? undefined
      : invalidInput(
          `OpenHawk can't apply filters_override yet: ${changes.join(", ")}. Set the filters in the query instead.`,
          "filters_override",
        );
  });

const unservedFilters = ({ filters }: HogQLQuery) => {
  const { date_from, date_to, daysOfWeek } = filters?.dateRange ?? {};
  return Object.entries({
    "dateRange.date_from": SQL_DATE_FROM.test(date_from ?? "all")
      ? null
      : date_from,
    "dateRange.date_to": date_to,
    "dateRange.daysOfWeek": daysOfWeek,
    properties: filters?.properties,
    filterTestAccounts: filters?.filterTestAccounts,
  }).flatMap(([name, value]) => (isSet(value) ? [name] : []));
};

export const unsupportedModifier = (
  modifiers: Readonly<Record<string, unknown>>,
  timezone: string,
) => {
  const wrong = wrongForm(HARMLESS_MODIFIERS, modifiers);
  if (wrong !== undefined) {
    return invalidInput(
      `Invalid modifier ${wrong.name}: ${wrong.reason}`,
      "modifiers",
    );
  }
  const modifier = Object.entries(modifiers).find(([name, value]) =>
    changesAnswer(name, value, timezone),
  );
  return modifier === undefined
    ? undefined
    : invalidInput(
        `OpenHawk doesn't support this modifier on SQL queries: ${modifier[0]} = ${JSON.stringify(modifier[1])}.`,
        "modifiers",
      );
};

const endsNow = ({ filters }: HogQLQuery): boolean =>
  filters?.dateRange?.explicitDate === true &&
  !/^all$|h$/u.test(filters.dateRange.date_from ?? "all");

const sqlProblem = (query: HogQLQuery, timezone: string) => {
  const wrong = wrongForm(SQL_FIELDS, query);
  if (wrong !== undefined) {
    return invalidInput(`Invalid ${wrong.name}: ${wrong.reason}`, wrong.name);
  }
  const { filters } = query;
  const wrongFilter =
    wrongForm(FILTER_FIELDS, filters) ??
    wrongForm(DATE_FIELDS, filters?.dateRange);
  if (wrongFilter !== undefined) {
    return invalidInput(
      `Invalid ${wrongFilter.name} in filters: ${wrongFilter.reason}`,
      "filters",
    );
  }
  const source = (["connectionId", "executionTarget"] as const).find((name) =>
    isSet(query[name]),
  );
  if (source !== undefined) {
    return invalidInput(
      `OpenHawk can only query its own events, so it doesn't support ${source}.`,
      source,
    );
  }
  return unsupportedModifier(query.modifiers ?? {}, timezone);
};

export const settingsProblem = (
  {
    query,
    filters_override: override,
    limit_context: limitContext,
    refresh,
  }: Payload,
  timezone: string,
) =>
  Effect.gen(function* () {
    if (limitContext === "posthog_ai" && query.kind !== "TrendsQuery") {
      return invalidInput(
        "OpenHawk doesn't support limit_context. Set a limit in the query instead.",
        "limit_context",
      );
    }
    if (refresh === "force_async") {
      return invalidInput(
        "OpenHawk can't run a query in the background yet: refresh = force_async. Use force_blocking instead.",
        "refresh",
      );
    }
    const problem =
      (yield* overrideProblem(override ?? {}, query)) ??
      (isSql(query) ? sqlProblem(query, timezone) : undefined);
    if (problem !== undefined || !isSql(query)) {
      return problem;
    }
    const unserved = unservedFilters(query);
    if (
      (unserved.length === 0 && !endsNow(query)) ||
      !(yield* readsFilters(query))
    ) {
      return problem;
    }
    return unserved.length > 0
      ? invalidInput(
          `OpenHawk can't apply these filters to a SQL query yet: ${unserved.join(", ")}. It takes dateRange.date_from as a number of days or hours, such as -30d or -24h. Set the rest in the query instead.`,
          "filters",
        )
      : invalidInput(
          "OpenHawk can't end a SQL query's date range at the current time yet: explicitDate. Leave it out to include all of today.",
          "filters",
        );
  });
