import { beforeAll, describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { loadParser } from "../../cloud/sql/check-query.ts";
import { runInMemory } from "./duckdb-memory.ts";
import { record } from "./hogql-values.ts";
import { runOnStandIn } from "./query-stand-in.ts";

beforeAll(() => loadParser());

const EVENTS = [
  record(1, {}, { event: "a" }),
  record(2, {}, { event: "a" }),
  record(3, {}, { event: "b" }),
];
const TOTAL = "SELECT 'total' AS k, count() AS n FROM events";
const EACH = "SELECT event AS k, count() AS n FROM events GROUP BY k";

describe.each([
  ["R2 SQL's stand-in", runOnStandIn],
  ["DuckDB", runInMemory],
] as const)("UNION ALL on %s", (_name, run) => {
  it.effect.each([
    [
      `WITH e AS (SELECT event FROM events) SELECT 'total' AS k, count() AS n FROM e UNION ALL SELECT event AS k, count() AS n FROM e GROUP BY k`,
      ["a,2", "b,1", "total,3"],
    ],
    [`${TOTAL} UNION ALL ${EACH}`, ["a,2", "b,1", "total,3"]],
    [
      `SELECT * FROM ((${TOTAL} UNION ALL ${EACH}) UNION ALL ${TOTAL})`,
      ["a,2", "b,1", "total,3", "total,3"],
    ],
    [
      `SELECT * FROM ((${TOTAL} UNION ALL ${EACH}) ORDER BY n DESC LIMIT 2)`,
      ["a,2", "total,3"],
    ],
    [`(${TOTAL} UNION ALL ${EACH}) ORDER BY n LIMIT 1`, ["b,1"]],
    [
      `(SELECT event AS k, 1 AS n FROM events ORDER BY k DESC LIMIT 1) UNION ALL (SELECT ') UNION ALL (SELECT', 2)`,
      [") UNION ALL (SELECT,2", "b,1"],
    ],
    [
      `SELECT event, (SELECT count() FROM events) FROM events WHERE event IN (SELECT event FROM events WHERE event = 'b' UNION ALL SELECT 'c')`,
      ["b,3"],
    ],
    [`SELECT (SELECT max(n) FROM (${TOTAL} UNION ALL ${EACH})) AS n`, ["3"]],
  ] as const)("%s", ([query, expected]) =>
    Effect.gen(function* test() {
      const { rows } = yield* run(query, EVENTS);
      expect(rows.map(String).toSorted()).toEqual(expected);
    }),
  );
});
