import { beforeAll, describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { loadParser } from "../../cloud/sql/check-query.ts";
import { runInMemory } from "./duckdb-memory.ts";
import { at, values } from "./hogql-values.ts";
import { runOnStandIn } from "./query-stand-in.ts";

beforeAll(() => loadParser());

describe("toUnixTimestamp64Milli gives the milliseconds of ClickHouse 26.9's source", () => {
  it.effect.each([
    ["2026-12-16T13:47:58.923456Z", 1_797_428_878_923],
    ["2026-12-16T13:47:58.923999Z", 1_797_428_878_923],
    ["1987-01-05T18:49:59.813000Z", 536_870_999_813],
    ["2039-01-30T11:34:34.838000Z", 2_180_000_074_838],
    ["1969-12-31T23:59:58.500000Z", -1500],
  ] as const)("%s is %i in both engines", ([time, expected]) =>
    Effect.gen(function* test() {
      const query =
        "SELECT toUnixTimestamp64Milli(toDateTime(properties.x)), toUnixTimestamp64Milli(toTimeZone(timestamp, 'Asia/Tokyo')), toUnixTimestamp64Milli(NULL) FROM events";
      for (const run of [runOnStandIn, runInMemory]) {
        const { rows } = yield* run(query, values("x", [time]), {
          env: { timezone: "America/New_York" },
        });
        expect(rows).toEqual([[expected, 1_797_332_400_000, null]]);
      }
    }),
  );

  it.effect.each([
    ["2026-12-16T13:47:58.923999Z", 1_797_428_878_923],
    ["2039-01-30T11:34:34.838000Z", 2_180_000_074_838],
  ] as const)("for an event's own time, %s", ([time, expected]) =>
    Effect.gen(function* test() {
      for (const run of [runOnStandIn, runInMemory]) {
        const { rows } = yield* run(
          "SELECT toUnixTimestamp64Milli(minIf(timestamp, event = 'example')), toUnixTimestamp64Milli(max(timestamp)) FROM events",
          [at(1, time)],
        );
        expect(rows).toEqual([[expected, expected]]);
      }
    }),
  );

  it.effect("cutting part of a millisecond before 1970 towards zero", () =>
    Effect.gen(function* test() {
      const { rows } = yield* runInMemory(
        "SELECT toUnixTimestamp64Milli(toDateTime(properties.x)) FROM events",
        values("x", ["1969-12-31T23:59:59.999500Z"]),
      );
      expect(rows).toEqual([[0]]);
    }),
  );
});
