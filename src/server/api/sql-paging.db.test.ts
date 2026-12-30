import { beforeAll, expect, layer } from "@effect/vitest";
import { Clock, Effect, Layer } from "effect";

import { recordingsByDay } from "../../shared/recordings-by-day.ts";
import { freshQueryCache } from "../hawkql/execute.ts";
import {
  adminLayer,
  adminQuery,
  SEED_TIMEOUT_MS,
  seedTwoProjects,
} from "../testing/admin-database.ts";
import { testApp } from "../testing/app.ts";
import { dataFusionForSqlite } from "../testing/datafusion-sqlite.ts";
import { hawkqlSyntax, sample } from "../testing/sql-archive.ts";
import {
  call,
  decodeResult,
  otherProject,
  refused,
  select,
} from "./sql-db-fixtures.ts";

const DAY_MS = 86_400_000;

const numbered = (count: number) =>
  Array.from({ length: count }, (_unused, index) => sample(1, index));

const unionSyntax = (sql: string) => dataFusionForSqlite(hawkqlSyntax(sql));

beforeAll(
  () => seedTwoProjects.pipe(Effect.provide(adminLayer)),
  SEED_TIMEOUT_MS,
);

layer(Layer.merge(adminLayer, testApp), {
  excludeTestServices: true,
})("POST /api/projects/{id}/query row limits", (it) => {
  // The first five rows are PostHog's own cases:
  it.effect.each([
    [undefined, 100, 100, false, 100],
    [undefined, 168, 100, true, 100],
    [500, 600, 500, true, 500],
    [500, 300, 300, false, 500],
    [60_000, 50_001, 49_999, true, 49_999],
    [null, 101, 100, true, 100],
    [5000, 5001, 5000, true, 5000],
    [5000, 5000, 5000, false, 5000],
    [10_001, 10_002, 10_001, true, 10_001],
    [10_001, 10_001, 10_001, false, 10_001],
  ] as const)(
    "answers a limit of %s over %s rows with %s rows, hasMore %s and limit %s",
    ([requested, stored, returned, hasMore, limit]) =>
      Effect.gen(function* test() {
        const { status, body } = yield* call(
          {
            query: "select uuid from events",
            ...(requested === undefined ? {} : { limit: requested }),
          },
          { records: numbered(stored) },
        );
        expect(status).toBe(200);
        const result = decodeResult(body);
        expect(result.results).toHaveLength(returned);
        expect(result).toMatchObject({ hasMore, limit, offset: 0 });
      }),
    60_000,
  );

  it.effect("pages through every row with limit and offset", () =>
    Effect.gen(function* test() {
      const records = numbered(5);
      const page = (offset: number) =>
        Effect.map(
          call(
            {
              query: "select uuid from events order by uuid",
              limit: 2,
              offset,
            },
            { records, key: null },
          ),
          ({ body }) => {
            const { results, ...paging } = decodeResult(body);
            return [
              results.flat(),
              paging.hasMore,
              paging.limit,
              paging.offset,
            ];
          },
        );
      const ids = records.map(({ uuid }) => uuid);
      expect([yield* page(0), yield* page(2), yield* page(4)]).toEqual([
        [ids.slice(0, 2), true, 2, 0],
        [ids.slice(2, 4), true, 2, 2],
        [ids.slice(4), false, 2, 4],
      ]);
    }),
  );

  it.effect("pages past 10,000 rows, each page from its own cache entry", () =>
    Effect.gen(function* test() {
      const records = numbered(10_050);
      const queryCache = freshQueryCache();
      const ids = records.map(({ uuid }) => uuid);
      for (const [offset, hasMore] of [
        [0, true],
        [40, false],
      ] as const) {
        const { body } = yield* call(
          {
            query: "select uuid from events order by uuid",
            limit: 10_020,
            offset,
          },
          { records, key: null, queryCache },
        );
        const result = decodeResult(body);
        expect(result.results.flat()).toEqual(
          ids.slice(offset, offset + 10_020),
        );
        expect(result).toMatchObject({ hasMore, limit: 10_020, offset });
      }
    }),
  );

  it.effect("names each column and its type in a result past 10,000 rows", () =>
    Effect.gen(function* test() {
      const result = yield* select(
        "select event, count() as n, event = 'event-p1' as first from events group by event limit 20000",
      );
      expect(result).toMatchObject({
        columns: ["event", "n", "first"],
        types: [
          ["event", "String"],
          ["n", "Int64"],
          ["first", "UInt8"],
        ],
        results: [["event-p1", 1, 1]],
      });
    }),
  );

  it.effect(
    "refuses a result past 10,000 rows that names another project",
    () =>
      Effect.gen(function* test() {
        expect(
          yield* refused(
            { query: "select event from events limit 20000" },
            { transform: otherProject },
          ),
        ).toMatchObject({
          status: 503,
          detail: "The query result failed the project check",
        });
      }),
  );

  it.effect.each([
    ["select uuid from events limit 5", 5],
    ["select uuid from events limit 0", 0],
    ["select uuid from events limit 200000", 50_000],
    ["select uuid from events union all select uuid from events limit 3", 103],
  ] as const)(
    "lets the query's own row limits win over the request's: %s",
    ([query, returned]) =>
      Effect.gen(function* test() {
        const { status, body } = yield* call(
          { query, limit: 500 },
          { records: numbered(50_001), transform: unionSyntax },
        );
        expect(status).toBe(200);
        const result = decodeResult(body);
        expect(result.results).toHaveLength(returned);
        expect(result).toMatchObject({
          hasMore: null,
          limit: null,
          offset: null,
        });
      }),
    60_000,
  );

  it.effect("refuses a UNION ALL that may be cut at 10,000 rows", () =>
    Effect.gen(function* test() {
      const query =
        "select uuid from events limit 6000 union all select uuid from events limit 6000";
      expect(
        yield* refused(
          { query },
          { records: numbered(5000), transform: unionSyntax },
        ),
      ).toMatchObject({ status: 400, code: "limit_too_large" });
      const fits = yield* select(query, {
        records: numbered(4999),
        transform: unionSyntax,
      });
      expect(fits.results).toHaveLength(9998);
    }),
  );

  it.effect.each([
    "select uuid from events limit 5",
    "select 1 as n union all select 2 as n",
  ])("refuses an offset beside the query's own row limits: %s", (query) =>
    Effect.gen(function* test() {
      const answer = yield* refused({ query, offset: 3 }, { key: null });
      expect(answer).toMatchObject({ status: 400, code: "hogql_error" });
      expect(answer.detail).toContain(
        "An offset only applies to a HogQL query that uses the default row limit",
      );
    }),
  );

  it.effect.each([
    { query: "select uuid from events", offset: 3 },
    { query: "select uuid from events limit 5 offset 3" },
    { query: "select n from (select 1 as n limit 5 offset 0)" },
    { query: "select uuid from events limit 5 offset 3 by event" },
    { query: recordingsByDay(7), offset: 3 },
  ])("refuses OFFSET with a personal API key: %o", (query) =>
    Effect.gen(function* test() {
      const answer = yield* refused(query);
      expect(answer).toMatchObject({ status: 400, code: "hogql_query_error" });
      expect(answer.detail).toContain(
        "OFFSET is not supported on queries made with a personal API key.",
      );
    }),
  );

  it.effect("runs an SQL OFFSET for a signed-in member", () =>
    Effect.gen(function* test() {
      const records = numbered(5);
      const result = yield* select(
        "select uuid from events order by uuid limit 2 offset 1",
        { records, key: null },
      );
      expect(result.results.flat()).toEqual(
        records.slice(1, 3).map(({ uuid }) => uuid),
      );
    }),
  );

  it.effect.each([
    '"limit": 0',
    '"limit": 1.5',
    '"limit": 1e999',
    '"offset": -1',
    '"offset": 0.5',
  ])("refuses %s", (field) =>
    Effect.gen(function* test() {
      expect(
        yield* refused(undefined, {
          rawBody: `{"query": {"kind": "HogQLQuery", "query": "select 1", ${field}}}`,
        }),
      ).toMatchObject({ status: 400, code: "invalid_input" });
    }),
  );

  it.effect("pages the recordings per day", () =>
    Effect.gen(function* test() {
      yield* adminQuery(
        `insert into session_recordings (project_id, session_id, distinct_id, first_timestamp, last_timestamp, retention_period_days, first_received_at)
         select 2, 'day-' || n, 'u', now() - n * interval '1 day', now(), 30, now() from generate_series(1, 3) n`,
      );
      const { body } = yield* call(
        { query: recordingsByDay(7), limit: 1, offset: 1 },
        { project: 2, key: null },
      );
      const twoDaysAgo = new Date((yield* Clock.currentTimeMillis) - 2 * DAY_MS)
        .toISOString()
        .slice(0, 10);
      expect(decodeResult(body)).toMatchObject({
        results: [[twoDaysAgo, 1]],
        hasMore: true,
        limit: 1,
        offset: 1,
      });
    }),
  );
});
