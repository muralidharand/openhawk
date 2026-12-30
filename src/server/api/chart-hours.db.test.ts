import { afterEach, beforeEach, expect, vi } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { rangedPanel } from "../../client/panels/dashboard-range.ts";
import { everyTime } from "../../client/panels/templates.ts";
import { template } from "../../client/panels/testing.ts";
import { onEachDatabase } from "../testing/databases.ts";
import {
  sqlBehind,
  sqlRows,
  started,
  totals,
  trendRows,
} from "./chart-days.test-support.ts";

const HOUR = 3_600_000;
const refreshed = Schema.decodeUnknownSync(
  Schema.Struct({ last_refresh: Schema.String }),
);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
});

const shown = (kind: string, range: "1h" | "24h") => {
  const saved = template(kind).build({ days: 30, event: "$pageview" });
  const chart = rangedPanel(saved, range);
  if (chart === undefined) {
    throw new Error(`${kind} has no date range`);
  }
  return chart;
};

onEachDatabase("A range of hours", (it) => {
  it.effect.each([
    {
      change: "half an hour forward",
      timezone: "Australia/Lord_Howe",
      now: "2026-10-04T00:15:00.500Z",
      minutes: ["2026-10-04T10:15:00+11:00", "2026-10-04T11:15:00+11:00"],
      hours: ["2026-10-03T10:30:00+10:30", "2026-10-04T11:00:00+11:00"],
    },
    {
      change: "an hour back",
      timezone: "America/New_York",
      now: "2026-11-01T06:30:00.500Z",
      minutes: ["2026-11-01T01:30:00-04:00", "2026-11-01T01:30:00-05:00"],
      hours: ["2026-10-31T02:00:00-04:00", "2026-11-01T01:00:00-05:00"],
    },
  ])(
    "is exact to the millisecond when the clocks go $change",
    ({ timezone, now, minutes, hours }) =>
      Effect.gen(function* () {
        vi.setSystemTime(now);
        const at = Date.parse(now);
        const { ask } = yield* started(
          timezone,
          [
            at - 24 * HOUR - 1,
            at - 24 * HOUR,
            at - HOUR - 1,
            at - HOUR,
            at,
            at + 1,
          ].map((time) => new Date(time).toISOString()),
          (timestamp) => ({
            event: "$pageview",
            distinct_id: `visitor ${timestamp}`,
            timestamp,
            properties: { $pathname: "/cart", $browser: "Firefox" },
          }),
        );
        for (const { range, total, ends, data } of [
          {
            range: "1h",
            total: 2,
            ends: minutes,
            data: [1, ...Array.from({ length: 59 }, () => 0), 1],
          },
          {
            range: "24h",
            total: 4,
            ends: hours,
            data: [1, ...Array.from({ length: 22 }, () => 0), 2, 1],
          },
        ] as const) {
          const answer = (kind: string) => ask(shown(kind, range).source);
          const [line] = trendRows(yield* answer("events-per-day")).results;
          expect([line.days[0], line.days.at(-1)]).toEqual(ends);
          expect(new Set(line.days).size).toBe(data.length);
          expect(line.data).toEqual(data);
          for (const kind of ["top-events", "event-count"]) {
            expect(totals(yield* answer(kind)).results, kind).toMatchObject([
              { aggregated_value: total },
            ]);
          }
          for (const kind of ["top-pages", "browsers"]) {
            expect(sqlRows(yield* answer(kind)).results, kind).toMatchObject([
              [expect.any(String), total],
            ]);
          }
          for (const kind of ["unique-users", "recordings-per-day"]) {
            const body = yield* answer(kind);
            const { rows } = everyTime(
              shown(kind, range),
              sqlRows(body).results.map(([day, value]) => ({ day, value })),
              refreshed(body).last_refresh,
            );
            expect(
              rows.map(({ value }) => value),
              kind,
            ).toEqual(data);
            expect(rows.map(({ day }) => Date.parse(String(day)))).toEqual(
              line.days.map((day) => Date.parse(day)),
            );
          }
          const behind = sqlRows(
            yield* ask({
              kind: "HogQLQuery",
              query: sqlBehind(shown("events-per-day", range)),
            }),
          );
          expect(behind.results.map(([, value]) => value)).toEqual(
            data.filter((value) => value > 0),
          );
        }
      }),
  );
});
