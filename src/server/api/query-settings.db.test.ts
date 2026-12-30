import { beforeAll, expect, layer } from "@effect/vitest";
import { Effect, Layer } from "effect";

import {
  adminLayer,
  adminQuery,
  KEYS,
  SEED_TIMEOUT_MS,
  seedTwoProjects,
} from "../testing/admin-database.ts";
import { testApp } from "../testing/app.ts";
import { call, decodeResult, refused, sinkLayer } from "./sql-db-fixtures.ts";

const COUNT = "select count() as events from events";
const FILTERED = `${COUNT} where {filters}`;
const VARIABLE = {
  "0193-plan": { variableId: "0193-plan", code_name: "plan", value: "pro" },
};
const PROPERTY = {
  type: "event",
  key: "plan",
  operator: "exact",
  value: ["pro"],
};
const TRENDS = {
  kind: "TrendsQuery",
  series: [{ kind: "EventsNode", event: null }],
  dateRange: { date_from: "-7d" },
  interval: "day",
  trendsFilter: { display: "BoldNumber" },
};

interface Settings {
  readonly query?: string;
  readonly [name: string]: unknown;
}
type Case = readonly [Settings, Settings];

const UNKNOWN_FIELDS: readonly Case[] = [
  [{ query: COUNT, sampling: 0.1 }, {}],
  [{ query: COUNT }, { filter_override: { date_from: "-14d" } }],
  [{ query: FILTERED }, { filters_override: { dateFrom: "-14d" } }],
];

const HARMLESS: readonly Case[] = [
  [{}, { name: "visits" }],
  [{}, { refresh: null }],
  [{}, { refresh: "blocking" }],
  [{}, { refresh: "async" }],
  [
    {},
    {
      async: false,
      client_query_id: "0193",
      limit_context: null,
      refresh: "force_blocking",
    },
  ],
  [
    {
      connectionId: null,
      explain: null,
      modifiers: null,
      name: "Signups",
      response: null,
      sendRawQuery: false,
      tags: { productKey: "product_analytics" },
      variables: {},
      version: 1,
    },
    { filters_override: null, variables_override: null },
  ],
  [{ modifiers: {} }, { filters_override: {}, variables_override: {} }],
  [
    {},
    {
      filters_override: {
        breakdown_filter: null,
        date_from: null,
        date_to: null,
        explicitDate: false,
        filterTestAccounts: false,
        interval: null,
        properties: [],
      },
    },
  ],
  [{}, { filters_override: { date_from: "all" } }],
  [
    { filters: { dateRange: { date_from: "-30d" } } },
    { filters_override: { date_from: "-30d" } },
  ],
  [
    {},
    {
      filters_override: { interval: "week", compareFilter: { compare: true } },
    },
  ],
  [{ query: COUNT }, { filters_override: { date_from: "-14d" } }],
  [
    { variables: VARIABLE },
    { variables_override: { "0193-plan": { value: "free" } } },
  ],
  [
    {
      modifiers: {
        bounceRateDurationSeconds: 10,
        bounceRatePageViewMode: "count_pageviews",
        convertToProjectTimezone: true,
        customChannelTypeRules: [],
        dataWarehouseEventsModifiers: [],
        inCohortVia: "subquery",
        materializationMode: "disabled",
        optimizeProjections: false,
        personsOnEventsMode: "person_id_override_properties_on_events",
        sessionTableVersion: "auto",
        timings: true,
        useMaterializedViews: false,
      },
    },
    {},
  ],
];

const sent = (query: object, request: object = {}) => ({
  rawBody: JSON.stringify({
    query: { kind: "HogQLQuery", ...query },
    ...request,
  }),
});

const ending = (query: string, date_from: string) =>
  sent({
    query,
    filters: { dateRange: { date_from, explicitDate: true } },
  });

beforeAll(
  () =>
    Effect.gen(function* seed() {
      yield* seedTwoProjects;
      yield* adminQuery(
        `update projects set settings = settings || '{"timezone": "America/New_York"}' where id = 1`,
      );
    }).pipe(Effect.provide(adminLayer)),
  SEED_TIMEOUT_MS,
);

layer(Layer.mergeAll(adminLayer, sinkLayer, testApp), {
  excludeTestServices: true,
})("Settings on /query/", (it) => {
  it.effect.each([
    { date_from: "-14d" },
    { date_from: "2024-07-07", date_to: "2024-07-14" },
    { date_to: "-1d" },
    { properties: [PROPERTY] },
    { filterTestAccounts: true },
  ])("refuses a dashboard filter that reaches {filters}: %o", (override) =>
    Effect.gen(function* test() {
      const answer = yield* refused(
        undefined,
        sent({ query: FILTERED }, { filters_override: override }),
      );
      expect(answer).toMatchObject({
        status: 400,
        type: "validation_error",
        code: "invalid_input",
        attr: "filters_override",
      });
      expect(answer.detail).toContain(Object.keys(override).join(", "));
    }),
  );

  it.effect.each([
    { convertToProjectTimezone: false },
    { personsOnEventsMode: "person_id_no_override_properties_on_events" },
    { bounceRateDurationSeconds: 30 },
    { bounceRatePageViewMode: "uniq_urls" },
    { sessionTableVersion: "v1" },
    { sessionTimestampBufferMinutes: 0 },
    { materializationMode: "legacy_null_as_string" },
    {
      dataWarehouseEventsModifiers: [
        {
          table_name: "orders",
          id_field: "id",
          timestamp_field: "at",
          distinct_id_field: "user",
        },
      ],
    },
    { convertToProjectTimezon: false },
  ])("refuses a modifier that changes the answer: %o", (modifiers) =>
    Effect.gen(function* test() {
      const answer = yield* refused(
        undefined,
        sent({ query: COUNT, modifiers }),
      );
      expect(answer).toMatchObject({
        status: 400,
        code: "invalid_input",
        attr: "modifiers",
      });
      expect(answer.detail).toContain(Object.keys(modifiers).join());
    }),
  );

  it.effect.each([
    { connectionId: "0193-warehouse" },
    { connectionId: "0193-warehouse", sendRawQuery: true },
    { executionTarget: "managed_trino" },
  ])("refuses to answer for another data source: %o", (setting) =>
    Effect.gen(function* test() {
      expect(
        yield* refused(undefined, sent({ query: COUNT, ...setting })),
      ).toMatchObject({ status: 400, attr: Object.keys(setting)[0] });
    }),
  );

  it.effect.each([
    [{ variables: VARIABLE }, {}],
    [
      { variables: VARIABLE },
      { variables_override: { "0193-plan": { value: "free" } } },
    ],
  ])("refuses a query that reads a variable: %o %o", ([query, request]) =>
    Effect.gen(function* test() {
      const answer = yield* refused(
        undefined,
        sent(
          {
            query: `${COUNT} where properties.plan = {variables.plan}`,
            ...query,
          },
          request,
        ),
      );
      expect(answer.status).toBe(400);
      expect(answer.detail).toContain("{variables.plan}");
    }),
  );

  it.effect.each(UNKNOWN_FIELDS)(
    "refuses a field that PostHog doesn't know: %o %o",
    ([query, request]) =>
      Effect.gen(function* test() {
        expect(yield* refused(undefined, sent(query, request))).toMatchObject({
          status: 400,
          type: "validation_error",
        });
      }),
  );

  it.effect.each([
    { date_from: "-14d" },
    { date_from: "-7d", explicitDate: true },
    { interval: "week" },
    { filterTestAccounts: true },
  ])("refuses a dashboard filter on a chart query: %o", (override) =>
    Effect.gen(function* test() {
      expect(
        yield* refused(undefined, {
          rawBody: JSON.stringify({
            query: TRENDS,
            filters_override: override,
          }),
        }),
      ).toMatchObject({ status: 400, attr: "filters_override" });
    }),
  );

  it.effect.each(HARMLESS)("answers as before with %o %o", ([query, request]) =>
    Effect.gen(function* test() {
      const answer = yield* call(
        undefined,
        sent({ query: FILTERED, ...query }, request),
      );
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      const plain = yield* call(
        undefined,
        sent({
          query: FILTERED,
          ...(query.query === undefined ? {} : { query: query.query }),
          ...(query["filters"] === undefined
            ? {}
            : { filters: query["filters"] }),
        }),
      );
      expect(decodeResult(answer.body).results).toEqual(
        decodeResult(plain.body).results,
      );
    }),
  );

  it.effect("refuses a filter that ends the range at the current time", () =>
    Effect.gen(function* test() {
      expect(
        yield* refused(
          undefined,
          sent(
            {
              query: FILTERED,
              filters: { dateRange: { date_from: "-7d" } },
            },
            { filters_override: { date_from: "-7d", explicitDate: true } },
          ),
        ),
      ).toMatchObject({ status: 400, attr: "filters_override" });
    }),
  );

  it.effect("refuses a SQL query whose range ends at the current time", () =>
    Effect.gen(function* test() {
      expect(yield* refused(undefined, ending(FILTERED, "-7d"))).toMatchObject({
        status: 400,
        attr: "filters",
      });
      for (const same of [ending(FILTERED, "all"), ending(COUNT, "-7d")]) {
        expect((yield* call(undefined, same)).status).toBe(200);
      }
      expect(yield* refused(undefined, ending(FILTERED, ""))).toMatchObject({
        status: 400,
      });
      const hours = yield* call(undefined, ending(FILTERED, "-24h"));
      expect(hours.status).toBe(200);
    }),
  );

  it.effect.each([
    null,
    { dateRange: null, filterTestAccounts: null, properties: null },
    { dateRange: { date_from: null, date_to: null, daysOfWeek: null } },
  ])("answers as without filters when they are empty: %o", (filters) =>
    Effect.gen(function* test() {
      const answer = yield* call(undefined, sent({ query: FILTERED, filters }));
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      const plain = yield* call(undefined, sent({ query: COUNT }));
      expect(decodeResult(answer.body).results).toEqual(
        decodeResult(plain.body).results,
      );
    }),
  );

  it.effect.each([
    { dateRange: { date_from: "2026-12-01", date_to: "2026-12-08" } },
    { properties: [PROPERTY] },
    { filterTestAccounts: true },
  ])("refuses filters it can't apply only where {filters} is: %o", (filters) =>
    Effect.gen(function* test() {
      expect(
        yield* refused(undefined, sent({ query: FILTERED, filters })),
      ).toMatchObject({ status: 400, attr: "filters" });
      expect(
        (yield* call(undefined, sent({ query: COUNT, filters }))).status,
      ).toBe(200);
    }),
  );

  it.effect.each(["force_async", "bad", true])(
    "refuses to refresh a query in a way it can't: %s",
    (refresh) =>
      Effect.gen(function* test() {
        const answer = yield* refused(
          undefined,
          sent({ query: COUNT }, { refresh }),
        );
        expect(answer).toMatchObject({ status: 400, type: "validation_error" });
        expect(JSON.stringify(answer)).toContain("refresh");
      }),
  );

  it.effect("refuses the row limit for PostHog's assistant", () =>
    Effect.gen(function* test() {
      expect(
        yield* refused(
          undefined,
          sent({ query: COUNT }, { limit_context: "posthog_ai" }),
        ),
      ).toMatchObject({ status: 400, attr: "limit_context" });
    }),
  );

  it.effect.each([
    [TRENDS, { date_from: "-7d", interval: "day" }],
    [TRENDS, { explicitDate: true, metricFilters: [{ key: "job" }] }],
    [{ kind: "EventsQuery", select: ["event"] }, { interval: "week" }],
  ] as const)(
    "answers %o with a filter that changes nothing: %o",
    ([query, override]) =>
      Effect.gen(function* test() {
        const answer = yield* call(undefined, {
          rawBody: JSON.stringify({ query, filters_override: override }),
        });
        expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      }),
  );

  it.effect("takes UTC times from a project that is in UTC", () =>
    Effect.gen(function* test() {
      const answer = yield* call(undefined, {
        ...sent({
          query: COUNT,
          modifiers: { convertToProjectTimezone: false },
        }),
        project: 2,
        key: KEYS[2],
      });
      expect(answer.status).toBe(200);
    }),
  );
});
