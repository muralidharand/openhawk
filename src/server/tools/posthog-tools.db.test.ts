import { beforeAll, expect, layer } from "@effect/vitest";
import { listTools } from "@every-app/sdk/testing";
import { Effect, Layer, Predicate, Schema } from "effect";

import { adminLayer, SEED_TIMEOUT_MS } from "../testing/admin-database.ts";
import posthog from "../testing/posthog-mcp-tools.json" with { type: "json" };
import {
  answer,
  issueOf,
  PERSON_1,
  refusal,
  seedTools,
  sinkLayer,
  worker,
} from "../testing/tools.ts";

beforeAll(() => seedTools, SEED_TIMEOUT_MS);

const Keys = Schema.Struct({
  required: Schema.Array(Schema.String),
  optional: Schema.Array(Schema.String),
});

const TOOLS = Object.entries(
  Schema.decodeUnknownSync(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        title: Schema.String,
        annotations: Schema.Record(Schema.String, Schema.Boolean),
        input: Schema.Struct({
          properties: Schema.Array(Schema.String),
          required: Schema.Array(Schema.String),
        }),
        output: Schema.Record(Schema.String, Keys),
      }),
    ),
  )(posthog.tools),
).map(([name, { title, annotations, input, output }]) => ({
  name: name.replaceAll("-", "_"),
  title,
  annotations,
  input,
  output,
}));

const decodeInput = Schema.decodeUnknownSync(
  Schema.Struct({
    properties: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    required: Schema.optional(Schema.Array(Schema.String)),
  }),
);

const ID_IS_THE_PROJECT = new Set(["project_get", "project_settings_update"]);
const WITHOUT_PROJECT = new Set([
  ...ID_IS_THE_PROJECT,
  "project_create",
  "projects_get",
]);
const IGNORED = new Set(["client_query_id"]);
const OWN_INPUTS: Readonly<Record<string, readonly string[]>> = {
  error_tracking_issues_partial_update: ["text_version"],
  project_settings_update: ["api_token", "confirm_api_token_change"],
};
const OWN_OUTPUTS: Readonly<Record<string, readonly string[]>> = {
  query_error_tracking_issue: ["text_version"],
};
const LACKED_OUTPUTS = new Set(["_agentNote"]);

const REQUIRED: Readonly<Record<string, unknown>> = {
  group_key: "group-p1",
  group_type_index: 0,
  issueId: "0193f6d2-7c1e-7000-8000-000000000001",
  query: "select 1",
};

interface Hints {
  readonly name: string;
}

const byName = (left: Hints, right: Hints) => (left.name < right.name ? -1 : 1);

const catalog = Effect.promise(() => listTools(worker));

const offered = (name: string) =>
  Effect.map(catalog, ({ tools }) =>
    decodeInput(tools.find((tool) => tool.name === name)?.inputSchema),
  );

const record = (value: unknown): Readonly<Record<string, unknown>> =>
  Predicate.isObject(value) ? value : {};

const first = (value: unknown): unknown =>
  Array.isArray(value) ? value[0] : undefined;

const partOf = (part: string, body: unknown): unknown => {
  if (part === "aggregations") {
    return record(first(record(body)["results"]))["aggregations"];
  }
  return part === "rows"
    ? first(Array.isArray(body) ? body : record(body)["results"])
    : body;
};

layer(Layer.merge(adminLayer, sinkLayer), { excludeTestServices: true })(
  "OpenHawk's MCP tools, held to PostHog's own definitions",
  (it) => {
    it.effect("have PostHog's names, titles and hints", () =>
      Effect.gen(function* test() {
        const { tools, warnings } = yield* catalog;
        expect(warnings ?? []).toEqual([]);
        expect(
          tools
            .map(({ name, title, risk, annotations }) => ({
              name,
              title,
              reads: risk === "read",
              destroys: annotations?.destructiveHint === true,
              repeats: annotations?.idempotentHint === true,
            }))
            .toSorted(byName),
        ).toEqual(
          TOOLS.map(({ name, title, annotations }) => ({
            name,
            title,
            reads: annotations["readOnlyHint"],
            destroys: annotations["destructiveHint"],
            repeats: annotations["idempotentHint"],
          })).toSorted(byName),
        );
      }),
    );

    it.effect.each(TOOLS)(
      "$name takes PostHog's inputs and refuses by name those it lacks",
      ({ name, input }) =>
        Effect.gen(function* test() {
          const { properties = {}, required = [] } = yield* offered(name);
          expect(required.toSorted()).toEqual(input.required);
          const names = Object.keys(properties);
          expect(names.includes("project_id")).toBe(!WITHOUT_PROJECT.has(name));
          expect(
            names.filter(
              (key) =>
                ![
                  "project_id",
                  ...input.properties,
                  ...(OWN_INPUTS[name] ?? []),
                ].includes(key),
            ),
          ).toEqual([]);
          const lacking = input.properties.filter(
            (key) => !names.includes(key) && !IGNORED.has(key),
          );
          for (const key of lacking) {
            const refused = yield* refusal(name, {
              ...(WITHOUT_PROJECT.has(name) ? {} : { project_id: 1 }),
              ...Object.fromEntries(
                required.map((each) => [
                  each,
                  name.startsWith("insight_") && each === "query"
                    ? { kind: "TrendsQuery" }
                    : (REQUIRED[each] ?? 1),
                ]),
              ),
              [key]: "x",
            });
            expect(refused).toBe(
              `OpenHawk doesn't support ${key} yet. Leave it out.`,
            );
          }
        }),
    );

    it.effect.each(["favorited", "user"])(
      "insights_list refuses %s even when false, because PostHog filters on it",
      (key) =>
        Effect.gen(function* test() {
          expect(
            yield* refusal("insights_list", { project_id: 1, [key]: false }),
          ).toContain(key);
        }),
    );

    it.effect("return PostHog's fields and no others", () =>
      Effect.gen(function* test() {
        const issue = yield* issueOf(1);
        const dashboard = record(
          yield* answer("dashboard_create", { project_id: 1, name: "Held" }),
        );
        const query = { kind: "TrendsQuery", series: [] };
        const insight = record(
          yield* answer("insight_create", {
            project_id: 1,
            name: "Held",
            query,
            dashboards: [dashboard["id"]],
          }),
        );
        const releases = yield* answer("error_tracking_releases_list", {
          project_id: 1,
        });
        const bodies: Record<string, unknown> = {
          dashboard_create: dashboard,
          insight_create: insight,
          error_tracking_releases_list: releases,
        };
        const calls: readonly (readonly [string, Record<string, unknown>])[] = [
          ["projects_get", {}],
          ["project_get", { id: 1 }],
          ["project_create", { name: "held" }],
          ["project_settings_update", { id: 1, timezone: "UTC" }],
          ["persons_list", { project_id: 1 }],
          ["persons_retrieve", { project_id: 1, id: PERSON_1 }],
          ["groups_types_list", { project_id: 1 }],
          ["groups_list", { project_id: 1, group_type_index: 0 }],
          [
            "groups_find",
            { project_id: 1, group_type_index: 0, group_key: "group-p1" },
          ],
          ["query_error_tracking_issues_list", { project_id: 1 }],
          ["query_error_tracking_issue", { project_id: 1, issueId: issue }],
          [
            "query_error_tracking_issue_events",
            { project_id: 1, issueId: issue },
          ],
          [
            "error_tracking_issues_partial_update",
            { project_id: 1, id: issue, status: "active" },
          ],
          [
            "error_tracking_releases_retrieve",
            {
              project_id: 1,
              id: record(partOf("rows", releases))["id"],
            },
          ],
          [
            "query_session_recordings_list",
            { project_id: 1, date_from: "-30d" },
          ],
          ["session_recording_get", { project_id: 1, id: "session-1" }],
          ["dashboards_get_all", { project_id: 1 }],
          ["dashboard_get", { project_id: 1, id: dashboard["id"] }],
          [
            "dashboard_update",
            { project_id: 1, id: dashboard["id"], pinned: true },
          ],
          ["insights_list", { project_id: 1 }],
          ["insight_get", { project_id: 1, id: insight["short_id"] }],
          ["insight_update", { project_id: 1, id: insight["id"], name: "New" }],
          ["insight_delete", { project_id: 1, id: insight["id"] }],
          ["dashboard_delete", { project_id: 1, id: dashboard["id"] }],
          ["persons_bulk_delete", { project_id: 2, distinct_ids: ["user-2"] }],
        ];
        for (const [name, args] of calls) {
          bodies[name] = yield* answer(name, args);
        }
        for (const { name, output } of TOOLS) {
          for (const [part, { required, optional }] of Object.entries(output)) {
            const keys = Object.keys(record(partOf(part, bodies[name])));
            const where = `${name} ${part}`;
            expect(keys, where).not.toEqual([]);
            expect
              .soft(
                keys.filter(
                  (key) =>
                    ![
                      ...required,
                      ...optional,
                      ...(OWN_OUTPUTS[name] ?? []),
                    ].includes(key),
                ),
                where,
              )
              .toEqual([]);
            expect
              .soft(keys, where)
              .toEqual(
                expect.arrayContaining(
                  required.filter((key) => !LACKED_OUTPUTS.has(key)),
                ),
              );
          }
        }
      }),
    );
  },
);
