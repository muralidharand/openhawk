import { describe, expect, it } from "@effect/vitest";

import { compiled, rejection } from "./testing.ts";

const NOW = "2026-12-15T12:00:00.000Z";

const ordered = (list: readonly object[] | undefined) =>
  list?.toSorted((left, right) =>
    JSON.stringify(left).localeCompare(JSON.stringify(right)),
  );
const WEEK = "2026-12-08T12:00:00.000Z";

describe("the events range a compiled query hands the reader", () => {
  it.each([
    [
      "SELECT count() FROM events WHERE timestamp > now() - INTERVAL 7 DAY",
      { lower: WEEK },
    ],
    [
      "SELECT count() FROM events WHERE timestamp >= '2026-12-01' AND timestamp < '2026-12-02'",
      { lower: "2026-12-01T00:00:00.000Z", upper: "2026-12-02T00:00:00.000Z" },
    ],
    [
      "SELECT count() FROM events WHERE timestamp BETWEEN '2026-01-01' AND '2026-06-30'",
      { lower: "2026-01-01T00:00:00.000Z", upper: "2026-06-30T00:00:00.000Z" },
    ],
    [
      "SELECT count() FROM events e WHERE e.timestamp > now() - INTERVAL 7 DAY AND e.timestamp < now()",
      { lower: WEEK, upper: NOW },
    ],
    [
      "SELECT count() FROM events a JOIN events b ON a.uuid = b.uuid WHERE a.timestamp > now() - INTERVAL 7 DAY AND b.timestamp > now() - INTERVAL 30 DAY",
      { lower: "2026-11-15T12:00:00.000Z" },
    ],
    [
      "WITH d AS (SELECT uuid FROM events WHERE timestamp > now() - INTERVAL 7 DAY) SELECT count() FROM d",
      { lower: WEEK },
    ],
    [
      "SELECT count() FROM events a JOIN (SELECT uuid FROM events WHERE timestamp > now() - INTERVAL 1 DAY) b ON a.uuid = b.uuid WHERE a.timestamp > now() - INTERVAL 7 DAY",
      { lower: WEEK },
    ],
    [
      "SELECT count() FROM (SELECT uuid FROM events WHERE timestamp > now() - INTERVAL 7 DAY)",
      { lower: WEEK },
    ],
    [
      "SELECT count() FROM events WHERE toDateTime(timestamp) >= '2026-12-01' AND toDateTime(timestamp) <= '2026-12-02'",
      { lower: "2026-12-01T00:00:00.000Z", upper: "2026-12-02T00:00:01.000Z" },
    ],
    [
      "SELECT count() FROM events WHERE toDateTime(timestamp) BETWEEN '2026-12-01' AND '2026-12-02'",
      { lower: "2026-12-01T00:00:00.000Z", upper: "2026-12-02T00:00:01.000Z" },
    ],
    [
      "SELECT count() FROM events WHERE timestamp > toDateTime(now() - INTERVAL 7 DAY)",
      { lower: WEEK },
    ],
    [
      "SELECT count() FROM events WHERE timestamp >= parseDateTimeBestEffort('2026-12-01T00:00:00Z') AND timestamp < parseDateTimeBestEffortOrNull('2026-12-02T09:00:00+09:00')",
      { lower: "2026-12-01T00:00:00.000Z", upper: "2026-12-02T00:00:00.000Z" },
    ],
    [
      "SELECT count() FROM events WHERE timestamp >= parseDateTimeBestEffort('2026-12-01', 'Asia/Tokyo')",
      { lower: "2026-11-30T15:00:00.000Z" },
    ],
    [
      "SELECT count() FROM events WHERE timestamp > toDateTime('2026-03-31') - INTERVAL 1 MONTH",
      { lower: "2026-02-28T00:00:00.000Z" },
    ],
    [
      "SELECT count() FROM events WHERE timestamp > toDateTime('2024-05-31') - INTERVAL 1 QUARTER",
      { lower: "2024-02-29T00:00:00.000Z" },
    ],
    [
      "SELECT count() FROM events WHERE timestamp > toDateTime('2024-02-29') - INTERVAL 1 YEAR",
      { lower: "2023-02-28T00:00:00.000Z" },
    ],
    [
      "SELECT count() FROM events WHERE timestamp > toDateTime('2024-02-29 06:30:00') + INTERVAL 12 MONTH",
      { lower: "2025-02-28T06:30:00.000Z" },
    ],
    [
      "SELECT count() FROM events WHERE timestamp > toDateTime('2026-01-31') - INTERVAL 2 MONTH",
      { lower: "2025-11-30T00:00:00.000Z" },
    ],
    [
      "SELECT count() FROM events a JOIN events b ON a.uuid = b.uuid WHERE a.timestamp > now() - INTERVAL 7 DAY AND a.timestamp < now() - INTERVAL 1 DAY AND b.timestamp > now() - INTERVAL 7 DAY AND b.timestamp < now() - INTERVAL 1 DAY",
      { lower: WEEK, upper: "2026-12-14T12:00:00.000Z" },
    ],
    [
      "SELECT count() FROM events a LEFT JOIN events b ON a.uuid = b.uuid WHERE a.timestamp > now() - INTERVAL 7 DAY AND a.timestamp < now() - INTERVAL 1 DAY AND b.timestamp > now() - INTERVAL 7 DAY AND b.timestamp < now() - INTERVAL 1 DAY",
      { lower: WEEK },
    ],
    [
      "SELECT count() FROM events WHERE timestamp >= '2026-12-01T00:00:00+00:00'",
      { lower: "2026-12-01T00:00:00.000Z" },
    ],
    [
      "SELECT count() FROM events WHERE timestamp >= '2026-12-01 09:00:00+09:00'",
      { lower: "2026-12-01T00:00:00.000Z" },
    ],
    [
      "SELECT count() FROM events WHERE timestamp >= toDate(today()) - INTERVAL 7 DAY",
      { lower: "2026-12-08T00:00:00.000Z" },
    ],
    [
      "SELECT count() FROM events WHERE timestamp >= CAST('2026-12-15' AS DATE) + INTERVAL 12 HOUR + INTERVAL 12 HOUR",
      { lower: "2026-12-16T00:00:00.000Z" },
    ],
    [
      "SELECT count() FROM events WHERE timestamp <= CAST('2026-12-15' AS DATE) - INTERVAL 60 MINUTE",
      { upper: "2026-12-14T23:00:00.000Z" },
    ],
    [
      "SELECT count() FROM events WHERE timestamp >= '2026-12-01' AND (event = 'a' OR (SELECT count() FROM events WHERE timestamp >= '2026-11-01') > NULL)",
      { lower: "2026-12-01T00:00:00.000Z" },
    ],
  ])("%s", (query, range) => {
    expect(compiled(query).range).toEqual(range);
  });

  it.each([
    ["event = 'signup'", ["signup"]],
    ["'signup' = event AND properties.x = 'a'", ["signup"]],
    [
      "event IN ('signup', 'it''s') AND uuid != '0193f6d2-7c1e-7000-8000-0000000000c1'",
      ["signup", "it's"],
    ],
    ["(properties.x = 'a' AND (event = 'signup'))", ["signup"]],
  ])("names the only events it can read: %s", (where, events) => {
    const { range } = compiled(`SELECT count() FROM events WHERE ${where}`);
    expect(range).toEqual({ events });
  });

  it.each([
    "SELECT count() FROM d",
    "SELECT count() FROM d x JOIN d y ON x.uuid = y.uuid",
    "SELECT count() FROM d UNION ALL SELECT count() FROM d",
  ])("names the events of a WITH, however often it is read: %s", (query) => {
    const cte = "WITH d AS (SELECT uuid FROM events WHERE event = 'a')";
    expect(compiled(`${cte} ${query}`).range).toEqual({ events: ["a"] });
  });

  it.each([
    "SELECT count() FROM events WHERE event = 'a' OR properties.x = 'b'",
    "SELECT count() FROM events WHERE NOT event = 'a'",
    "SELECT count() FROM events WHERE event != 'a'",
    "SELECT count() FROM events WHERE event NOT IN ('a', 'b')",
    "SELECT count() FROM events WHERE event IN ('a', distinct_id)",
    "SELECT count() FROM events WHERE event = distinct_id",
    "SELECT count() FROM events WHERE event LIKE 'a'",
    "SELECT count() FROM events WHERE lower(event) = 'a'",
    "SELECT count() FROM events WHERE distinct_id = 'a'",
    "SELECT count() FROM events WHERE if(event = 'a', 1, 0) = 1",
    "SELECT lower(event) AS event FROM events WHERE event = 'a'",
    "SELECT event, count() FROM events GROUP BY event HAVING event = 'a'",
    "SELECT countIf(event = 'a') FROM events",
    "SELECT count() FROM (SELECT event FROM events) WHERE event = 'a'",
    "SELECT count() FROM events a JOIN events b ON a.uuid = b.uuid WHERE a.event = 'a' AND b.event = 'a'",
    "SELECT count() FROM events a LEFT JOIN events b ON a.uuid = b.uuid WHERE b.event = 'a'",
    "SELECT count() FROM (SELECT 1 AS n) a LEFT JOIN events b ON a.n = 1 WHERE b.event = 'a'",
    "SELECT count() FROM events WHERE event = 'a' UNION ALL SELECT count() FROM events",
    "SELECT count() FROM events WHERE event = 'a' AND uuid IN (SELECT uuid FROM events)",
    "WITH d AS (SELECT event FROM events) SELECT count() FROM d WHERE event = 'a'",
    "WITH d AS (SELECT uuid FROM events WHERE event = 'a') SELECT count() FROM d JOIN events e ON d.uuid = e.uuid",
    "WITH a AS (SELECT uuid FROM events WHERE event = 'a'), b AS (SELECT uuid FROM events WHERE event = 'b') SELECT count() FROM a JOIN b ON a.uuid = b.uuid",
    "SELECT count() FROM sessions WHERE $entry_current_url = 'a'",
  ])("names no events: %s", (query) => {
    expect(compiled(query).range.events).toBeUndefined();
  });

  it("leaves out a CTE that only a removed subquery reads", () => {
    const { range } = compiled(
      "WITH spare AS (SELECT uuid FROM events) SELECT count() FROM events WHERE timestamp >= '2026-12-01' AND (event = 'a' OR (SELECT count() FROM spare) > NULL)",
    );
    expect(range).toEqual({ lower: "2026-12-01T00:00:00.000Z" });
  });

  it("reads a subquery that the compiler removes with no range of its own", () => {
    expect(
      compiled(
        "SELECT count() FROM events WHERE timestamp >= '2026-12-01' AND (event = 'a' OR (SELECT count() FROM events WHERE timestamp >= '2026-11-01') > NULL)",
      ).perReference,
    ).toBeUndefined();
  });

  it("rejects WHERE aliases that expand too far without reading them all", () => {
    const aliases = Array.from({ length: 24 }, (_entry, index) =>
      index === 0
        ? "(event = 'x' AND timestamp > now() - INTERVAL 1 DAY) AS a0"
        : `(a${String(index - 1)} AND a${String(index - 1)}) AS a${String(index)}`,
    );
    expect(
      rejection(`SELECT ${aliases.join(", ")} FROM events WHERE a23`),
    ).toBe("too_complex");
  });

  it.each([
    "SELECT count() FROM events",
    "SELECT count() FROM events WHERE event = 'x' OR timestamp > now() - INTERVAL 7 DAY",
    "SELECT count() FROM events WHERE NOT timestamp < now() - INTERVAL 7 DAY",
    "SELECT count() FROM events WHERE timestamp > properties.since",
    "SELECT count() FROM events a JOIN events b ON a.uuid = b.uuid WHERE a.timestamp > now() - INTERVAL 7 DAY",
    "SELECT count() FROM events WHERE timestamp > now() - INTERVAL 7 DAY AND uuid IN (SELECT uuid FROM events)",
    "SELECT 1 UNION ALL SELECT count() FROM events",
    "WITH d AS (SELECT uuid FROM events) SELECT count() FROM d WHERE 1 = 1",
    "SELECT toDateTime('2020-01-01') AS timestamp FROM events WHERE timestamp > now() - INTERVAL 7 DAY",
    "SELECT 1",
  ])("has no lower bound: %s", (query) => {
    expect(compiled(query).range.lower).toBeUndefined();
  });

  it.each([
    [
      "SELECT e.distinct_id FROM events e JOIN (SELECT distinct_id, min(timestamp) AS first_seen FROM events GROUP BY distinct_id) f ON e.distinct_id = f.distinct_id WHERE e.timestamp > now() - INTERVAL 7 DAY",
      [{}, { lower: WEEK }],
    ],
    [
      "SELECT count() FROM events a JOIN events b ON a.distinct_id = b.distinct_id WHERE a.timestamp > now() - INTERVAL 5 DAY AND b.timestamp > now() - INTERVAL 60 DAY AND b.timestamp < now() - INTERVAL 20 DAY",
      [
        {
          lower: "2026-10-16T12:00:00.000Z",
          upper: "2026-11-25T12:00:00.000Z",
        },
        { lower: "2026-12-10T12:00:00.000Z" },
      ],
    ],
    [
      "SELECT count() FROM events properties WHERE properties.timestamp >= '2026-12-10' AND timestamp >= toDateTime('2026-12-01') UNION ALL SELECT count() FROM events",
      [{}, { lower: "2026-12-01T00:00:00.000Z" }],
    ],
    [
      "SELECT count() FROM events WHERE timestamp >= toDateTime(toDate(now())) - INTERVAL 60 MINUTE UNION ALL SELECT count() FROM events",
      [{}, { lower: "2026-12-14T23:00:00.000Z" }],
    ],
    [
      "SELECT count() FROM events WHERE timestamp > now() - INTERVAL 1 MONTH UNION ALL SELECT count() FROM events",
      [{}, { lower: "2026-11-15T12:00:00.000Z" }],
    ],
  ])("reads each reference over its own range: %s", (query, ranges) => {
    expect(
      ordered(compiled(query).perReference?.scopes.map((scope) => scope.range)),
    ).toEqual(ordered(ranges));
  });
});
