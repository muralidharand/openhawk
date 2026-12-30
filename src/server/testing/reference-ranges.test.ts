import { beforeAll, describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { r2SqlRejection } from "../../cloud/lake/reads/r2-sql-rules.ts";
import { loadParser } from "../../cloud/sql/check-query.ts";
import { compiled, ENV } from "../hawkql/compile/testing.ts";
import { scopedAs } from "../storage/basin-scope.ts";
import type { PersonKeyEntry } from "../storage/person-identity.ts";
import type { StreamRecord } from "../storage/stream-record.ts";
import { runOnStandIn, STAND_IN_PROJECT } from "./query-stand-in.ts";

const BUILD_ID = "0193f6d2-7c1e-7000-8000-000000000001";

beforeAll(() => loadParser());

const NOW = Date.parse(ENV.now);
const FLOOR = {
  floor: "2016-01-01T00:00:00.000000Z",
  expired: null,
  days: 3650,
  distinct_id: null,
  cutoff: null,
  incarnation: "1",
};
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

interface Sent {
  readonly uuid?: string;
  readonly event: string;
  readonly person: string;
  readonly at: number;
  readonly received?: number;
  readonly properties?: string;
}

const records = (sent: readonly Sent[]): StreamRecord[] =>
  sent.map((item, index) => ({
    project_id: STAND_IN_PROJECT,
    uuid:
      item.uuid ?? `0193f6d2-7c1e-7000-8000-${String(index).padStart(12, "0")}`,
    event: item.event,
    distinct_id: item.person,
    properties: item.properties ?? "{}",
    timestamp: new Date(item.at).toISOString(),
    received_at: new Date(item.received ?? item.at).toISOString(),
    kind: "event",
    session_id: null,
    request_index: 0,
  }));

const rowsOf = (
  query: string,
  sent: readonly Sent[],
  options: {
    readonly personKeys?: readonly PersonKeyEntry[];
    readonly timezone?: string;
  } = {},
) =>
  Effect.map(
    runOnStandIn(query, records(sent), {
      ...(options.personKeys === undefined
        ? {}
        : { personKeys: options.personKeys }),
      ...(options.timezone === undefined
        ? {}
        : { env: { timezone: options.timezone } }),
    }),
    ({ rows }) => rows,
  );

const sorted = (rows: readonly (readonly unknown[])[]) =>
  rows.toSorted((left, right) =>
    JSON.stringify(left).localeCompare(JSON.stringify(right)),
  );

const RETRIED = "0193f6d2-7c1e-7000-8000-00000000beef";

const ACTIVITY: Sent[] = [
  { event: "$pageview", person: "ada", at: NOW - 200 * DAY },
  { event: "$pageview", person: "ada", at: NOW - 2 * DAY },
  { event: "$pageview", person: "ada", at: NOW - DAY },
  { event: "$pageview", person: "bo", at: NOW - 3 * DAY },
  { event: "$pageview", person: "bo", at: NOW - 2 * DAY },
  { event: "$pageview", person: "cy", at: NOW - 40 * DAY },
  { event: "$pageview", person: "dee", at: NOW - 30 * DAY },
  { event: "$pageview", person: "dee", at: NOW - 4 * DAY },
  {
    uuid: RETRIED,
    event: "$pageview",
    person: "eve",
    at: NOW - 7 * DAY - HOUR,
    received: NOW - 7 * DAY - HOUR,
  },
  {
    uuid: RETRIED,
    event: "$pageview",
    person: "eve",
    at: NOW - 7 * DAY + HOUR,
    received: NOW - 7 * DAY + 2 * HOUR,
  },
  { event: "$pageview", person: "eve", at: NOW - 90 * DAY },
];

describe("each events reference reads its own time range", () => {
  it.effect(
    "a first-seen subquery with no time filter still sees every earlier event",
    () =>
      Effect.gen(function* test() {
        const rows = yield* rowsOf(
          `SELECT e.distinct_id, count() AS views
           FROM events e
           JOIN (SELECT distinct_id, min(timestamp) AS first_seen FROM events GROUP BY distinct_id) f
             ON e.distinct_id = f.distinct_id
           WHERE e.timestamp > now() - INTERVAL 7 DAY AND f.first_seen < now() - INTERVAL 7 DAY
           GROUP BY e.distinct_id
           ORDER BY e.distinct_id`,
          ACTIVITY,
        );
        expect(rows).toEqual([
          ["ada", 2],
          ["dee", 1],
        ]);
      }),
  );

  it.effect("a self-join reads each side over its own range", () =>
    Effect.gen(function* test() {
      const rows = yield* rowsOf(
        `SELECT a.distinct_id, count() AS pairs
         FROM events a JOIN events b ON a.distinct_id = b.distinct_id
         WHERE a.timestamp > now() - INTERVAL 5 DAY
           AND b.timestamp > now() - INTERVAL 60 DAY AND b.timestamp < now() - INTERVAL 20 DAY
         GROUP BY a.distinct_id
         ORDER BY a.distinct_id`,
        ACTIVITY,
      );
      expect(rows).toEqual([["dee", 1]]);
    }),
  );

  it.effect("a CTE used twice keeps its range next to another range", () =>
    Effect.gen(function* test() {
      const rows = yield* rowsOf(
        `WITH recent AS (
           SELECT distinct_id, count() AS n FROM events
           WHERE timestamp > now() - INTERVAL 5 DAY GROUP BY distinct_id
         )
         SELECT e.distinct_id, x.n, y.n
         FROM events e
         JOIN recent x ON e.distinct_id = x.distinct_id
         JOIN recent y ON e.distinct_id = y.distinct_id
         WHERE e.timestamp < now() - INTERVAL 25 DAY
         ORDER BY e.distinct_id`,
        ACTIVITY,
      );
      expect(rows).toEqual([
        ["ada", 2, 2],
        ["dee", 1, 1],
      ]);
    }),
  );

  it.effect(
    "UNION ALL members each read their own range, or every event without one",
    () =>
      Effect.gen(function* test() {
        const rows = yield* rowsOf(
          `SELECT 'recent' AS k, count() AS n FROM events WHERE timestamp > now() - INTERVAL 7 DAY
           UNION ALL
           SELECT 'old', count() FROM events WHERE timestamp < now() - INTERVAL 35 DAY
           UNION ALL
           SELECT 'all', count() FROM events WHERE event = '$pageview' OR timestamp > now()`,
          ACTIVITY,
        );
        expect(sorted(rows)).toEqual(
          sorted([
            ["recent", 5],
            ["old", 3],
            ["all", 10],
          ]),
        );
      }),
  );

  it.effect(
    "a query too large for one scope per range still returns every row",
    () =>
      Effect.gen(function* test() {
        const keys: PersonKeyEntry[] = [
          { distinctId: "bo", key: "d:ada", retired: [] },
          ...Array.from({ length: 1700 }, (_entry, index) => ({
            distinctId: `ghost-${String(index).padStart(5, "0")}`,
            key: `person-${String(index).padStart(5, "0")}`,
            retired: [],
          })),
        ];
        const rows = yield* rowsOf(
          `SELECT count() AS views
           FROM events e
           JOIN (SELECT person_id, min(timestamp) AS first_seen FROM events GROUP BY person_id) f
             ON e.person_id = f.person_id
           WHERE e.timestamp > now() - INTERVAL 7 DAY AND f.first_seen < now() - INTERVAL 7 DAY`,
          ACTIVITY,
          { personKeys: keys },
        );
        expect(rows).toEqual([[5]]);
      }),
  );

  it.effect(
    "a filter on another reference's alias in other letter case leaves this one whole",
    () =>
      Effect.gen(function* test() {
        const rows = yield* rowsOf(
          `SELECT 'joined' AS k, count() AS n
           FROM events a LEFT JOIN events A ON a.distinct_id = A.distinct_id AND A.event = 'signup'
           WHERE a.timestamp >= toDateTime('2026-12-10') AND A.event = ''
           UNION ALL
           SELECT 'all', count() FROM events`,
          [
            {
              event: "signup",
              person: "fay",
              at: Date.parse("2026-12-02T09:00:00Z"),
            },
            {
              event: "$pageview",
              person: "fay",
              at: Date.parse("2026-12-14T09:00:00Z"),
            },
            {
              event: "$pageview",
              person: "fay",
              at: Date.parse("2026-12-15T09:00:00Z"),
            },
          ],
        );
        expect(sorted(rows)).toEqual(
          sorted([
            ["joined", 0],
            ["all", 3],
          ]),
        );
      }),
  );

  it.effect(
    "a property named timestamp does not narrow the events it is read from",
    () =>
      Effect.gen(function* test() {
        const stamped = '{"timestamp":"2026-12-15"}';
        const rows = yield* rowsOf(
          `SELECT 'stamped' AS k, count() AS n FROM events properties
           WHERE properties.timestamp >= '2026-12-10' AND timestamp >= toDateTime('2026-12-01')
           UNION ALL
           SELECT 'all', count() FROM events`,
          [
            {
              event: "$pageview",
              person: "gus",
              at: Date.parse("2026-12-02T09:00:00Z"),
              properties: stamped,
            },
            {
              event: "$pageview",
              person: "gus",
              at: Date.parse("2026-12-14T09:00:00Z"),
              properties: stamped,
            },
            {
              event: "$pageview",
              person: "gus",
              at: Date.parse("2026-12-15T09:00:00Z"),
              properties: stamped,
            },
          ],
        );
        expect(sorted(rows)).toEqual(
          sorted([
            ["stamped", 3],
            ["all", 3],
          ]),
        );
      }),
  );

  it.effect(
    "a date in a project east of UTC starts at that zone's midnight",
    () =>
      Effect.gen(function* test() {
        const rows = yield* rowsOf(
          `SELECT 'local' AS k, count() AS n FROM events WHERE timestamp >= '2026-12-15'
         UNION ALL
         SELECT 'all', count() FROM events`,
          [
            {
              event: "$pageview",
              person: "ivy",
              at: Date.parse("2026-12-14T14:30:00Z"),
            },
            {
              event: "$pageview",
              person: "ivy",
              at: Date.parse("2026-12-14T23:30:00Z"),
            },
            {
              event: "$pageview",
              person: "ivy",
              at: Date.parse("2026-12-15T06:00:00Z"),
            },
          ],
          { timezone: "Asia/Tokyo" },
        );
        expect(sorted(rows)).toEqual(
          sorted([
            ["local", 2],
            ["all", 3],
          ]),
        );
      }),
  );

  it.effect(
    "a date-like filter on another column leaves the events whole",
    () =>
      Effect.gen(function* test() {
        const rows = yield* rowsOf(
          `SELECT 'named' AS k, count() AS n FROM events WHERE distinct_id >= '2026-12-10'
         UNION ALL
         SELECT 'all', count() FROM events`,
          [
            {
              event: "$pageview",
              person: "2026-12-11",
              at: Date.parse("2026-12-02T09:00:00Z"),
            },
            {
              event: "$pageview",
              person: "2026-12-11",
              at: Date.parse("2026-12-14T09:00:00Z"),
            },
            {
              event: "$pageview",
              person: "2026-12-01",
              at: Date.parse("2026-12-14T10:00:00Z"),
            },
          ],
        );
        expect(sorted(rows)).toEqual(
          sorted([
            ["named", 2],
            ["all", 3],
          ]),
        );
      }),
  );

  it.effect("a query at the compiled SQL limit still runs with one range", () =>
    Effect.gen(function* test() {
      const rows = yield* rowsOf(
        `SELECT count(person_id) FROM events WHERE timestamp > now() - INTERVAL 7 DAY AND event != '${"x".repeat(59_409)}' UNION ALL SELECT count(person_id) FROM events`,
        ACTIVITY,
      );
      expect(sorted(rows)).toEqual(sorted([[5], [10]]));
    }),
  );

  it("a query at Basin's set-operation limit keeps one range on the identity build", () => {
    const members = Array.from(
      { length: 63 },
      (_entry, index) =>
        `SELECT count(person_id) FROM events WHERE timestamp > now() - INTERVAL ${String(1 + (index % 2))} DAY`,
    );
    const result = compiled(members.join(" UNION ALL "));
    const scoped = scopedAs("openhawk_scoped_events")(
      STAND_IN_PROJECT,
      [FLOOR],
      result.sql,
      {
        personKeys: [],
        build: { id: BUILD_ID, batch: 0, rows: 0, checksum: 0 },
        range: result.range,
        perReference: result.perReference,
      },
    );
    expect(r2SqlRejection(scoped)).toBeUndefined();
  });
});
