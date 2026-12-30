import { afterEach, beforeEach, expect, vi } from "@effect/vitest";
import { Effect } from "effect";

import type { PanelQuery } from "../../client/api/dashboards.ts";
import { rangedPanel } from "../../client/panels/dashboard-range.ts";
import { template } from "../../client/panels/testing.ts";
import { onEachDatabase, portableSql } from "../testing/databases.ts";
import {
  minutesFrom,
  sqlBehind,
  sqlRows,
  started,
  totals,
  trendRows,
} from "./chart-days.test-support.ts";

const NOW = "2026-11-10T12:00:00.000Z";
const DAYS = 90;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse(NOW), toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
});

const ZONES = [
  {
    timezone: "UTC",
    visits: [
      "2026-10-31T23:59:00.000Z",
      "2026-11-01T00:00:00.000Z",
      "2026-11-01T23:59:00.000Z",
      "2026-11-02T00:00:00.000Z",
    ],
    days: [
      ["2026-10-31", 1],
      ["2026-11-01", 2],
      ["2026-11-02", 1],
    ],
  },
  {
    timezone: "America/New_York",
    visits: [
      "2026-11-01T03:59:00.000Z",
      "2026-11-01T04:00:00.000Z",
      "2026-11-01T05:30:00.000Z",
      "2026-11-01T06:30:00.000Z",
      "2026-11-02T04:59:00.000Z",
      "2026-11-02T05:00:00.000Z",
    ],
    days: [
      ["2026-10-31", 1],
      ["2026-11-01", 4],
      ["2026-11-02", 1],
    ],
  },
  {
    timezone: "Australia/Adelaide",
    visits: [
      "2026-10-03T14:29:00.000Z",
      "2026-10-03T14:30:00.000Z",
      "2026-10-04T13:29:00.000Z",
      "2026-10-04T13:30:00.000Z",
    ],
    days: [
      ["2026-10-03", 1],
      ["2026-10-04", 2],
      ["2026-10-05", 1],
    ],
  },
  {
    timezone: "Asia/Kolkata",
    visits: [
      "2026-11-01T18:29:00.000Z",
      "2026-11-01T18:30:00.000Z",
      "2026-11-02T18:29:00.000Z",
      "2026-11-02T18:30:00.000Z",
    ],
    days: [
      ["2026-11-01", 1],
      ["2026-11-02", 2],
      ["2026-11-03", 1],
    ],
  },
  {
    timezone: "America/Santiago",
    now: "2026-12-05T12:00:00.000Z",
    visits: ["2026-09-06T03:30:00.000Z", "2026-09-06T04:30:00.000Z"],
    days: [["2026-09-06", 1]],
  },
];

const ranged = (kind: string): PanelQuery => {
  const chart = rangedPanel(template(kind).build({ event: "visit" }), DAYS);
  if (chart === undefined) {
    throw new Error(`${kind} has no date range`);
  }
  return chart;
};

const SAVED_QUERY = {
  kind: "DataVisualizationNode",
  source: {
    kind: "HogQLQuery",
    query:
      "select toDate(timestamp) as day, count() as visits from events where {filters} and event = 'visit' group by day order by day",
    filters: { dateRange: { date_from: `-${DAYS}d` } },
  },
};

const FIRST_DAYS = [
  {
    timezone: "UTC",
    starts: {
      7: "2026-11-03T00:00:00Z",
      30: "2026-10-11T00:00:00Z",
      90: "2026-08-12T00:00:00Z",
    },
  },
  {
    timezone: "America/New_York",
    starts: {
      7: "2026-11-03T05:00:00Z",
      30: "2026-10-11T04:00:00Z",
      90: "2026-08-12T04:00:00Z",
    },
  },
  {
    timezone: "Australia/Adelaide",
    starts: {
      7: "2026-11-02T13:30:00Z",
      30: "2026-10-10T13:30:00Z",
      90: "2026-08-11T14:30:00Z",
    },
  },
  {
    timezone: "Asia/Kolkata",
    starts: {
      7: "2026-11-02T18:30:00Z",
      30: "2026-10-10T18:30:00Z",
      90: "2026-08-11T18:30:00Z",
    },
  },
];
const FIRST_DAY = { 7: "2026-11-03", 30: "2026-10-11", 90: "2026-08-12" };
const TODAY = "2026-11-10";
const TOMORROW = "2026-11-11T08:00:00.000Z";

onEachDatabase("A project's days", (it) => {
  it.effect.each(ZONES)(
    "start and end at the same times in charts, SQL, saved queries and recordings in $timezone",
    ({ timezone, visits, days, now = NOW }) =>
      Effect.gen(function* () {
        vi.setSystemTime(now);
        const { ask, save } = yield* started(timezone, visits);
        const chart = ranged("events-per-day");
        const [trend] = trendRows(yield* ask(chart.source)).results;
        const sql = sqlRows(
          yield* ask({ kind: "HogQLQuery", query: sqlBehind(chart) }),
        );
        expect(yield* save(SAVED_QUERY)).toEqual({
          query: SAVED_QUERY,
          timezone,
        });
        const plays = sqlRows(yield* ask(ranged("recordings-per-day").source));
        expect({
          chart: trend.days.flatMap((day, at) =>
            trend.data[at] === 0 ? [] : [[day, trend.data[at]]],
          ),
          sql: sql.results,
          kept: sqlRows(yield* ask(SAVED_QUERY.source)).results,
          recordings: plays.results,
        }).toEqual({ chart: days, sql: days, kept: days, recordings: days });
      }),
  );

  it.effect.each(
    FIRST_DAYS.flatMap(({ timezone, starts }) => [
      { timezone, starts, source: "hourly totals" },
      { timezone, starts, source: "lake" },
    ]),
  )(
    "hold the whole first day of 7, 30 and 90 days in every chart in $timezone, from the $source",
    ({ timezone, starts, source }) =>
      Effect.gen(function* () {
        const visits = [
          ...Object.values(starts).flatMap((start) => [
            minutesFrom(start, -1),
            minutesFrom(start, 0),
            minutesFrom(start, 31),
          ]),
          "2026-11-10T11:00:00.000Z",
        ];
        const { ask } = yield* started(
          timezone,
          [...visits, TOMORROW],
          (timestamp) => ({
            event: "$pageview",
            distinct_id: `visitor ${timestamp}`,
            timestamp,
            properties: { $pathname: "/cart", $browser: "Firefox" },
          }),
        );
        if (source === "lake") {
          yield* portableSql(
            `insert into basin_erasure (project_id, distinct_id, cutoff_received_at) values (1, 'gone', '${NOW}')`,
          );
        }
        for (const [days, first, total] of [
          [7, FIRST_DAY[7], 3],
          [30, FIRST_DAY[30], 6],
          [90, FIRST_DAY[90], 9],
        ] as const) {
          const chart = (kind: string) => {
            const { source: asked } = template(kind).build({
              days,
              event: "$pageview",
            });
            return ask(asked);
          };
          const perDay = (yield* chart("events-per-day").pipe(
            Effect.map((answer) => trendRows(answer).results),
          ))[0];
          expect(perDay.days[0], `${days} days`).toBe(first);
          expect(perDay.data[0], `${days} days`).toBe(2);
          expect(perDay.days.at(-1), `${days} days`).toBe(TODAY);
          expect(perDay.data.at(-1), `${days} days`).toBe(1);
          for (const kind of ["top-events", "event-count"]) {
            expect(
              totals(yield* chart(kind)).results.map(
                ({ aggregated_value: value }) => value,
              ),
              `${kind}, ${days} days`,
            ).toEqual([total]);
          }
          for (const kind of ["top-pages", "browsers"]) {
            expect(
              sqlRows(yield* chart(kind)).results.map(([, value]) => value),
              `${kind}, ${days} days`,
            ).toEqual([total]);
          }
          for (const kind of ["unique-users", "recordings-per-day"]) {
            const { results } = sqlRows(yield* chart(kind));
            expect(results[0], `${kind}, ${days} days`).toEqual([first, 2]);
            expect(
              results.find(([day]) => day === TODAY),
              `${kind}, ${days} days`,
            ).toEqual([TODAY, 1]);
          }
        }
      }),
  );

  it.effect(
    "run from the start of the first day to the end of today, unless the range is explicit",
    () =>
      Effect.gen(function* () {
        const { ask } = yield* started("UTC", ["2026-11-03T00:30:00Z", NOW]);
        const { source } = template("events-per-day").build({ days: 7 });
        for (const [explicit, expected] of [
          [
            { explicitDate: false },
            {
              results: [{ count: 2 }],
              resolved_date_range: {
                date_from: "2026-11-03T00:00:00.000Z",
                date_to: "2026-11-10T23:59:59.999Z",
              },
            },
          ],
          [
            { explicitDate: true },
            {
              results: [{ count: 1 }],
              resolved_date_range: {
                date_from: "2026-11-03T12:00:00.000Z",
                date_to: NOW,
              },
            },
          ],
        ] as const) {
          expect(
            yield* ask({
              ...source,
              dateRange: { date_from: "-7d", ...explicit },
            }),
          ).toMatchObject(expected);
        }
      }),
  );

  it.effect.each(["hourly totals", "lake"])(
    "of an explicit range hold only what happened from its exact start until now, from the %s",
    (source) =>
      Effect.gen(function* () {
        vi.setSystemTime("2026-12-07T00:30:00.000Z");
        const { ask } = yield* started("UTC", [
          "2026-12-06T00:05:00Z",
          "2026-12-06T00:30:00Z",
          "2026-12-07T00:30:00Z",
          "2026-12-07T00:30:01Z",
          "2026-12-07T01:05:00Z",
        ]);
        if (source === "lake") {
          yield* portableSql(
            `insert into basin_erasure (project_id, distinct_id, cutoff_received_at) values (1, 'gone', '${NOW}')`,
          );
        }
        const chart = (kind: string) =>
          ask({
            ...template(kind).build({ days: 7, event: "visit" }).source,
            dateRange: { date_from: "-1d", explicitDate: true },
          });
        expect(yield* chart("events-per-day")).toMatchObject({
          results: [
            { data: [1, 1], days: ["2026-12-06", "2026-12-07"], count: 2 },
          ],
          resolved_date_range: {
            date_from: "2026-12-06T00:30:00.000Z",
            date_to: "2026-12-07T00:30:00.000Z",
          },
        });
        for (const kind of ["top-events", "event-count"]) {
          expect(yield* chart(kind), kind).toMatchObject({
            results: [{ aggregated_value: 2 }],
          });
        }
      }),
  );
});
