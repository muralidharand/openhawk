import { beforeAll, describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { loadParser } from "../../cloud/sql/check-query.ts";
import { checkFilteredAggregates } from "./filtered-aggregates.ts";
import { record } from "./hogql-values.ts";
import { runOnStandIn } from "./query-stand-in.ts";

beforeAll(() => loadParser());

const EVENTS = ["open", "open", "pay"].map((event, index) =>
  record(index + 1, {}, { event }),
);

const LABELLED = "select 'a' as k, count() as c from events";
const AVERAGED =
  "select 'a' as k, avg(length(event)) as c from events where event = 'nope'";
const ARMS = `${LABELLED} union all select 'b' as k, count() as c from events where event = 'pay'`;

describe("a filter on a constant column of an aggregate", () => {
  it.effect.each([
    [`select k, c from (${LABELLED}) where k = 'a'`, [["a", 3]]],
    [`select k, c from (${LABELLED}) where k = 'b'`, []],
    [`select k, c from (${ARMS}) where k = 'b'`, [["b", 1]]],
    [`with t as (${ARMS}) select k, c from t where k = 'a'`, [["a", 3]]],
    [`select k from (select k, c from (${LABELLED})) where k = 'b'`, []],
    [`select k, c from (${ARMS}) where k = 'b' and c > 1`, []],
    [
      "select n, c from (select null as n, count() as c from events) where n is not null",
      [],
    ],
    [
      `select count() from events where event in (select k from (${LABELLED}) where k = 'b')`,
      [[0]],
    ],
    [`select k, c from (${LABELLED} having c > 5) where k = 'a'`, []],
    [`select k, c from (${LABELLED} offset 0) where k = 'b'`, []],
    [`select k, c from (${LABELLED} offset 1) where k = 'a'`, []],
    [`select k, c from (${LABELLED} limit 5) where k = 'b'`, []],
    [
      `select k, c from (${LABELLED} order by c limit 1 by c) where k = 'b'`,
      [],
    ],
    [
      "select k, m from (select 'a' as k, c + 1 as m from (select count() as c from events)) where k = 'a'",
      [["a", 4]],
    ],
    [
      "select k, c from (select 'a' as k, c from (select count() as c from events)) where k = 'b'",
      [],
    ],
    ["select 'a' as k, count() from events having k = 'b'", []],
    [`select k, c from (${AVERAGED}) where k = 'a'`, [["a", null]]],
    [`select k, c from (${AVERAGED}) where k = 'b'`, []],
    [`select count(c) from (${AVERAGED}) where k = 'b'`, [[0]]],
    [`select k, c from (${AVERAGED}) where k = 'a' and c > 0`, []],
    [
      `select b.c from (select 'a' as k) a join (${LABELLED}) b on a.k = b.k where a.k = 'b'`,
      [],
    ],
  ] as const)("%s", ([query, expected]) =>
    Effect.gen(function* test() {
      const { rows } = yield* runOnStandIn(query, EVENTS);
      expect(rows).toEqual(expected);
    }),
  );
});

const nested = (query: string) => () => {
  checkFilteredAggregates(`SELECT * FROM (${query}) AS "t"`);
};

describe("the stand-in's check of an aggregate's filter", () => {
  it.each([
    `SELECT 'a' AS "k", count(*) AS "c" FROM "e"`,
    `SELECT coalesce(sum("n"), 0) AS "c", CAST(NULL AS VARCHAR) AS "k" FROM "e"`,
    `SELECT "x" FROM "e" UNION ALL SELECT 1 AS "k", max("n") AS "c" FROM "e"`,
    `SELECT 'a' AS "k", count(*) AS "c" FROM (SELECT "n" FROM "e" LIMIT 1) AS "u"`,
    `SELECT count(*) AS "c" FROM "e"`,
  ])("refuses %s", (query) => {
    expect(nested(query)).toThrow("it needs LIMIT 1");
  });

  it.each([
    `SELECT 'a' AS "k", count(*) AS "c" FROM "e" LIMIT 1`,
    `SELECT 'a' AS "k", count(*) AS "c" FROM "e" GROUP BY "n"`,
    `SELECT 'a' AS "k", count(*) OVER () AS "c" FROM "e"`,
    `SELECT 'a' AS "k", "n" AS "c" FROM (SELECT count(*) AS "n" FROM "e" LIMIT 1) AS "u"`,
    `SELECT 'count(' AS "k", "n" AS "c" FROM "e"`,
    `SELECT count(*) AS c FROM e`,
  ])("takes %s", (query) => {
    expect(nested(query)).not.toThrow();
  });
});
