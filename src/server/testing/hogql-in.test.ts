import { beforeAll, describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { loadParser } from "../../cloud/sql/check-query.ts";
import { rejection, sqlOf } from "../hawkql/compile/testing.ts";
import { record } from "./hogql-values.ts";
import { runOnStandIn } from "./query-stand-in.ts";

beforeAll(() => loadParser());

const EVENTS = [
  record(1, { plan: "free", size: 1 }, { event: "a", distinct_id: "ann" }),
  record(2, { plan: "pro", size: 2 }, { event: "a", distinct_id: "bob" }),
  record(3, { plan: "pro", size: 2 }, { event: "b", distinct_id: "bob" }),
  record(4, { size: 3 }, { event: "b", distinct_id: "cat" }),
  record(5, { plan: "free" }, { event: "c", distinct_id: "cat" }),
];

describe("IN with a subquery gives ClickHouse 26.9's answers", () => {
  it.effect.each([
    ["event IN (SELECT event FROM events WHERE distinct_id = 'bob')", 4],
    ["event NOT IN (SELECT event FROM events WHERE distinct_id = 'bob')", 1],
    ["event IN (SELECT event FROM events WHERE event = 'none')", 0],
    ["event NOT IN (SELECT event FROM events WHERE event = 'none')", 5],
    ["distinct_id IN (SELECT properties.name FROM events)", 0],
    ["distinct_id NOT IN (SELECT properties.name FROM events)", 5],
    [
      "properties.plan IN (SELECT properties.plan FROM events WHERE event = 'b')",
      3,
    ],
    ["'free' NOT IN (SELECT properties.plan FROM events WHERE event = 'b')", 5],
    ["'pro' NOT IN (SELECT properties.plan FROM events WHERE event = 'b')", 0],
    [
      "toInt(properties.size) IN (SELECT count() FROM events GROUP BY event)",
      3,
    ],
    ["5 IN (SELECT count() FROM events)", 5],
    ["1 IN (SELECT max(toInt(properties.size)) FROM events)", 0],
    ["event IN (SELECT event FROM events ORDER BY event LIMIT 2)", 2],
    ["uuid IN (SELECT uuid FROM events ORDER BY uuid LIMIT 1 BY event)", 3],
    [
      "event IN (SELECT event FROM events WHERE event = 'a' UNION ALL SELECT event FROM events WHERE event = 'c')",
      3,
    ],
    [
      "event NOT IN (SELECT event FROM events WHERE event = 'a' UNION ALL SELECT event FROM events WHERE event = 'c')",
      2,
    ],
    ["event IN (SELECT name FROM (SELECT event AS name FROM events))", 5],
    ["event IN (SELECT DISTINCT event FROM events)", 5],
  ] as const)("%s", ([condition, expected]) =>
    Effect.gen(function* test() {
      const { rows } = yield* runOnStandIn(
        `SELECT count() FROM events WHERE ${condition}`,
        EVENTS,
      );
      expect(rows).toEqual([[expected]]);
    }),
  );

  it.each([
    ["event", "SELECT event FROM events", "''"],
    ["person_id", "SELECT person_id FROM events", "''"],
    ["event", "SELECT max(event) FROM events GROUP BY distinct_id", "''"],
    ["length(event)", "SELECT length(event) FROM events", "0"],
  ])(
    "NOT IN compares no value that can be null: %s, %s",
    (value, set, empty) => {
      const sql = sqlOf(
        `SELECT count() FROM events WHERE ${value} NOT IN (${set})`,
      );
      const [before, after] = sql.split(" NOT IN ");
      expect(before?.endsWith(`, ${empty})`)).toBe(true);
      expect(after).toMatch(/^\(SELECT coalesce\(/u);
    },
  );

  const SETS = {
    "pro and null": "SELECT properties.plan FROM events WHERE event = 'b'",
    pro: "SELECT properties.plan FROM events WHERE distinct_id = 'bob'",
    null: "SELECT properties.plan FROM events WHERE toInt(properties.size) = 3",
    nothing: "SELECT properties.plan FROM events WHERE event = 'none'",
    names: "SELECT distinct_id FROM events",
  } as const;

  it.effect.each([
    ["properties.plan", "pro and null", 3],
    ["properties.plan", "pro", 2],
    ["properties.plan", "null", 1],
    ["properties.plan", "nothing", 0],
    ["properties.plan", "names", 0],
    ["event", "pro and null", 0],
    ["event", "null", 0],
    ["'pro'", "pro and null", 5],
    ["'pro'", "null", 0],
    ["NULL", "pro and null", 5],
    ["NULL", "pro", 0],
    ["NULL", "nothing", 0],
  ] as const)("matches nulls as PostHog does: %s in %s", ([left, set, found]) =>
    Effect.gen(function* test() {
      const inside = `${left} IN (${SETS[set]})`;
      const outside = `${left} NOT IN (${SETS[set]})`;
      const counted = (condition: string) =>
        runOnStandIn(
          `SELECT count() FROM events WHERE ${condition}`,
          EVENTS,
        ).pipe(Effect.map(({ rows }) => rows));
      const { rows: named } = yield* runOnStandIn(
        `SELECT countIf(i), countIf(o), countIf(isNull(i)) FROM (SELECT ${inside} AS i, ${outside} AS o FROM events)`,
        EVENTS,
      );
      expect(named).toEqual([[found, 5 - found, 0]]);
      expect(yield* counted(inside)).toEqual([[found]]);
      expect(yield* counted(outside)).toEqual([[5 - found]]);
      expect(yield* counted(`NOT (${inside})`)).toEqual([[5 - found]]);
      expect(yield* counted(`${inside} OR event = 'none'`)).toEqual([[found]]);
    }),
  );

  it.effect.each([
    ["NULL", "SELECT max(event) FROM events WHERE event = 'none'", 0],
    ["NULL", "SELECT maxIf(event, event = 'none') FROM events", 0],
    ["NULL", "SELECT anyIf(event, event = 'none') FROM events", 0],
    [
      "NULL",
      "SELECT argMax(event, timestamp) FROM events WHERE event = 'none'",
      0,
    ],
    ["NULL", "SELECT avg(1) FROM events WHERE event = 'none'", 0],
    ["NULL", "SELECT median(1) FROM events WHERE event = 'none'", 0],
    ["NULL", "SELECT max(properties.plan) FROM events WHERE event = 'none'", 5],
    ["''", "SELECT max(event) FROM events WHERE event = 'none'", 5],
    [
      "NULL",
      "SELECT m FROM (SELECT max(event) AS m FROM events WHERE event = 'none')",
      0,
    ],
    ["NULL", "SELECT lower(max(event)) FROM events WHERE event = 'none'", 0],
    [
      "NULL",
      "SELECT nullIf(max(event), '') FROM events WHERE event = 'none'",
      5,
    ],
    ["event", "SELECT max(event) FROM events", 1],
    ["properties.plan", "SELECT max(properties.plan) FROM events", 2],
  ] as const)(
    "reads a total over no rows as PostHog does: %s in %s",
    ([left, set, expected]) =>
      Effect.gen(function* test() {
        const { rows } = yield* runOnStandIn(
          `SELECT count() FROM events WHERE ${left} IN (${set})`,
          EVENTS,
        );
        expect(rows).toEqual([[expected]]);
      }),
  );

  it.effect("compares conditions that a CTE leaves null", () =>
    Effect.gen(function* test() {
      const { rows } = yield* runOnStandIn(
        "WITH c AS (SELECT properties.plan AS p FROM events) SELECT count() FROM c WHERE (p = 'pro') IN (SELECT p = 'pro' FROM c)",
        EVENTS,
      );
      expect(rows).toEqual([[5]]);
    }),
  );

  it.each(["round(avg(length(event)))"])(
    "refuses a total that may stand for no rows: %s",
    (total) => {
      expect(
        rejection(
          `SELECT count() FROM events WHERE properties.plan IN (SELECT ${total} FROM events)`,
        ),
      ).toMatch(/^(?:unsupported_syntax|type_mismatch)$/u);
    },
  );

  it.effect.each([
    ["toInt(properties.size)", "toInt(properties.size)", 5],
    ["toFloat(properties.size)", "toFloat(properties.size)", 5],
    ["toInt(properties.size) = 2", "toInt(properties.size) = 3", 5],
    [
      "if(event = 'a', toStartOfDay(timestamp), NULL)",
      "if(event = 'c', toStartOfDay(timestamp), NULL)",
      5,
    ],
    ["toInt(properties.size)", "toInt(properties.size) + 1", 4],
  ] as const)("compares %s with %s", ([left, right, expected]) =>
    Effect.gen(function* test() {
      const { rows } = yield* runOnStandIn(
        `SELECT count() FROM events WHERE ${left} IN (SELECT ${right} FROM events)`,
        EVENTS,
      );
      expect(rows).toEqual([[expected]]);
    }),
  );

  it.each([
    ["SELECT countIf(event IN (SELECT event FROM events)) FROM events"],
    ["SELECT count() FROM events GROUP BY event IN (SELECT event FROM events)"],
    ["SELECT event FROM events ORDER BY event IN (SELECT event FROM events)"],
    ["SELECT DISTINCT event IN (SELECT event FROM events) FROM events"],
    [
      "SELECT row_number() OVER (PARTITION BY event IN (SELECT event FROM events)) FROM events",
    ],
    ["SELECT event FROM events LIMIT 1 BY event IN (SELECT event FROM events)"],
  ])("refuses it where the engine can't run it: %s", (query) => {
    expect(rejection(query)).toBe("unsupported_syntax");
  });

  it("refuses nullable values of different types", () => {
    expect(
      rejection(
        "SELECT count() FROM events WHERE properties.plan IN (SELECT count() FROM events)",
      ),
    ).toBe("type_mismatch");
  });

  it.each([
    "(event, distinct_id) IN (SELECT event, distinct_id FROM events)",
    "event IN (SELECT event, distinct_id FROM events)",
  ])("refuses more than one column: %s", (condition) => {
    expect(rejection(`SELECT count() FROM events WHERE ${condition}`)).toMatch(
      /^(?:syntax_error|unsupported_syntax)$/u,
    );
  });
});
