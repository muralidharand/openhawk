import { beforeAll, describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit } from "effect";

import { loadParser } from "../../cloud/sql/check-query.ts";
import { runInMemory } from "./duckdb-memory.ts";
import { record, values } from "./hogql-values.ts";
import { runOnStandIn } from "./query-stand-in.ts";

beforeAll(() => loadParser());

const ENGINES = [runOnStandIn, runInMemory];
const inZone = (timezone: string) => ({ env: { timezone } });
const NEW_YORK = inZone("America/New_York");

const BOTH =
  "select toDate(properties.x) as day, toDateTime(properties.x) as time from events";

const read = (query: string, texts: readonly unknown[], zone: string) =>
  Effect.gen(function* () {
    const answers: unknown[] = [];
    for (const run of ENGINES) {
      const { rows } = yield* run(query, values("x", texts), inZone(zone));
      answers.push(rows);
    }
    return answers;
  });

describe("dates in a text property, as ClickHouse 26.9 reads them for PostHog", () => {
  it.effect.each([
    ["2026-12-15", "2026-12-15", "2026-12-15T00:00:00.000", "05:00:00.000"],
    ["2026/12/15", "2026-12-15", "2026-12-15T00:00:00.000", "05:00:00.000"],
    ["20261215", "2026-12-15", "2026-12-15T00:00:00.000", "05:00:00.000"],
    [
      "2026-12-15 10:20:30",
      "2026-12-15",
      "2026-12-15T10:20:30.000",
      "15:20:30.000",
    ],
    [
      "2026-12-15T10:20:30.5",
      "2026-12-15",
      "2026-12-15T10:20:30.500",
      "15:20:30.500",
    ],
    ["2026-12-15 10:20", null, "2026-12-15T10:20:00.000", "15:20:00.000"],
    [" 2026-12-15 ", null, "2026-12-15T00:00:00.000", "05:00:00.000"],
    ["2026-12-15T10:20:30Z", null, "2026-12-15T10:20:30.000", "10:20:30.000"],
    [
      "2026-12-15T10:20:30.123Z",
      null,
      "2026-12-15T10:20:30.123",
      "10:20:30.123",
    ],
    [
      "2026-12-15T10:20:30+05:30",
      null,
      "2026-12-15T04:50:30.000",
      "04:50:30.000",
    ],
    [
      "2026-12-15T10:20:30-0800",
      null,
      "2026-12-15T18:20:30.000",
      "18:20:30.000",
    ],
    ["1700000000", null, "2023-11-14T22:13:20.000", "22:13:20.000"],
    ["1700000000123", null, "2023-11-14T22:13:20.123", "22:13:20.123"],
    ["1700000000.5", null, "2023-11-14T22:13:20.500", "22:13:20.500"],
  ] as const)("%s", ([text, day, utc, newYork]) =>
    Effect.gen(function* () {
      for (const [zone, time] of [
        ["UTC", utc],
        ["America/New_York", `${utc.slice(0, 11)}${newYork}`],
      ] as const) {
        const row = [day, `${time}000000Z`];
        expect(yield* read(BOTH, [text], zone)).toEqual([[row], [row]]);
      }
    }),
  );

  it.effect("toDate keeps to 1970-01-01 to 2149-06-06", () =>
    Effect.gen(function* () {
      const days = [["1970-01-01"], ["2149-06-06"], ["2028-02-29"]];
      expect(
        yield* read(
          "select toDate(properties.x) from events order by uuid",
          ["1955-11-05", "9999-12-31", "2028-02-29"],
          "UTC",
        ),
      ).toEqual([days, days]);
    }),
  );

  it.effect.each([
    [undefined],
    [null],
    [""],
    ["not a date"],
    ["iPhone 12"],
    ["buy May 5"],
    ["May 5 call me"],
    ["friend May 5"],
    ["2026-12-15t10:20:30"],
    ["192.168.1.1"],
    ["94107"],
    ["2026-1215"],
    [true],
    ["2026-12-15junk"],
  ])("%s is null", ([value]) =>
    Effect.gen(function* () {
      const row = [null, null];
      expect(yield* read(BOTH, [value], "America/New_York")).toEqual([
        [row],
        [row],
      ]);
    }),
  );

  it.effect("toDate reads eight digits only when nothing else is there", () =>
    Effect.gen(function* () {
      const days = [["2026-12-15"], [null], [null]];
      expect(
        yield* read(
          "select toDate(properties.x) from events order by uuid",
          ["2026.12.15", "2026-1215", "20261215 10:20:30"],
          "UTC",
        ),
      ).toEqual([days, days]);
    }),
  );

  it.effect("an hour starts on the clock of its own year", () =>
    Effect.gen(function* () {
      const rows = [
        ["1985-05-31T21:30:00.000000000Z", "1985-05-31T21:30:00.000000000Z"],
        ["2026-05-31T21:15:00.000000000Z", "1985-05-31T21:30:00.000000000Z"],
      ];
      expect(
        yield* read(
          "select toStartOfHour(toDateTime(properties.x)), toStartOfHour(toDateTime('1985-06-01 03:05:00')) from events order by uuid",
          ["1985-06-01 03:05:00", "2026-06-01 03:05:00"],
          "Asia/Kathmandu",
        ),
      ).toEqual([rows, rows]);
    }),
  );

  it.effect("a day that doesn't exist has no time", () =>
    Effect.gen(function* () {
      const none = [[null], [null], [null]];
      expect(
        yield* read(
          "select toDateTime(properties.x) from events",
          ["2026-02-29", "2026-04-31 10:00:00", "2026-13-01"],
          "UTC",
        ),
      ).toEqual([none, none]);
    }),
  );

  it.effect("New York's repeated hour is the earlier one", () =>
    Effect.gen(function* () {
      const rows = [
        ["2026-11-01T04:30:00.000000000Z"],
        ["2026-11-01T05:30:00.000000000Z"],
        ["2026-11-01T07:30:00.000000000Z"],
        ["2026-03-08T07:00:00.000000000Z"],
      ];
      expect(
        yield* read(
          "select toDateTime(properties.x) from events order by uuid",
          [
            "2026-11-01 00:30:00",
            "2026-11-01 01:30:00",
            "2026-11-01 02:30:00",
            "2026-03-08 03:00:00",
          ],
          "America/New_York",
        ),
      ).toEqual([rows, rows]);
    }),
  );

  it.effect.each([
    ["toDateTime", "12/15/2026"],
    ["toDateTime", "Dec 15, 2026"],
    ["toDateTime", "2026-1-5"],
    ["toDateTime", "2026-12-15 10:20:30 PM"],
    ["toDateTime", "2026-12-15 10:20:30 utc"],
    ["toDateTime", "Tuesday, Dec 15, 2026"],
    ["toDateTime", "utc May 5 2026"],
    ["toDateTime", "Tue 2026-12-15"],
    ["toDateTime", "5 May 2026 10:20:30 PM"],
    ["toDateTime", "2100-07-01"],
    ["toDateTime", "202612"],
    ["toDateTime", "999999999.5"],
    ["toDateTime", "2026/12-15"],
    ["toDate", "2026-1-5"],
  ])("%s fails on %s, which PostHog reads", ([name, text]) =>
    Effect.gen(function* () {
      for (const run of ENGINES) {
        const failed = yield* Effect.exit(
          Effect.gen(function* () {
            return yield* run(
              `select ${name}(properties.x) from events`,
              values("x", [text]),
            );
          }),
        );
        const error = Exit.isFailure(failed)
          ? Cause.pretty(failed.cause)
          : "an answer";
        expect(error).toContain(
          "from 1700 to 2099; properties.x has a date in another form.",
        );
        expect(error).not.toContain(text);
      }
    }),
  );
});

describe("parseDateTimeBestEffort", () => {
  it.effect("reads text as toDateTime does, in the zone it is given", () =>
    Effect.gen(function* () {
      const texts = ["2026-12-15T10:20:30.5Z", "2026-12-15", "soon", undefined];
      for (const [args, midnight] of [
        ["properties.x", "2026-12-15T05:00:00.000000000Z"],
        ["properties.x, 'Asia/Tokyo'", "2026-12-14T15:00:00.000000000Z"],
      ]) {
        const rows = [
          ["2026-12-15T10:20:30.500000000Z"],
          [midnight],
          [null],
          [null],
        ];
        expect(
          yield* read(
            `select parseDateTimeBestEffort(${args}) from events order by uuid`,
            texts,
            "America/New_York",
          ),
        ).toEqual([rows, rows]);
      }
    }),
  );
});

describe("using a date from a text property", () => {
  const signedUp = [
    record(1, { x: "2031-06-30T23:30:00-04:00" }),
    record(2, { x: "1955-11-05 00:15:00" }),
    record(3, { x: "not a date" }),
  ];

  it.effect.each([
    ["toDate(toDateTime(properties.x))", ["2031-06-30", "1955-11-05", null]],
    [
      "toString(toDateTime(properties.x))",
      ["2031-06-30 23:30:00.000000", "1955-11-05 00:15:00.000000", null],
    ],
    ["toHour(toDateTime(properties.x))", [23, 0, null]],
    [
      "toStartOfDay(toDateTime(properties.x))",
      [
        "2031-06-30T04:00:00.000000000Z",
        "1955-11-05T05:00:00.000000000Z",
        null,
      ],
    ],
    [
      "toDateTime(properties.x) + interval 1 month",
      [
        "2031-07-31T03:30:00.000000000Z",
        "1955-12-05T05:15:00.000000000Z",
        null,
      ],
    ],
    [
      "toDateTime(toDate(toDateTime(properties.x)))",
      [
        "2031-06-30T04:00:00.000000000Z",
        "1955-11-05T05:00:00.000000000Z",
        null,
      ],
    ],
    [
      "dateDiff('day', toDateTime(properties.x), toDateTime('2031-07-02'))",
      [2, 27_633, null],
    ],
  ] as const)("%s in New York", ([expression, expected]) =>
    Effect.gen(function* () {
      for (const run of ENGINES) {
        const { rows } = yield* run(
          `select ${expression} from events order by uuid`,
          signedUp,
          NEW_YORK,
        );
        expect(rows).toEqual(expected.map((value) => [value]));
      }
    }),
  );

  it.effect("filters by the text's day and groups a subquery by month", () =>
    Effect.gen(function* () {
      for (const run of ENGINES) {
        const { rows } = yield* run(
          "select toStartOfMonth(t) as month, count() from (select toDateTime(properties.x) as t from events where toDate(properties.x) >= toDate('2026-01-31')) group by month order by month",
          values("x", ["2026-01-31", "2026-02-28", "2026-02-01", "2026-01-30"]),
          NEW_YORK,
        );
        expect(rows).toEqual([
          ["2026-01-01", 1],
          ["2026-02-01", 2],
        ]);
      }
    }),
  );

  it.effect.each(["toDate", "toDateTime"])(
    "compares %s of the text with the event's own time",
    (name) =>
      Effect.gen(function* () {
        const trial = { trial_end: "2026-12-15" };
        const events = [
          record(1, trial, { timestamp: "2026-12-15T04:59:59.000000Z" }),
          record(2, trial, { timestamp: "2026-12-15T05:00:00.000000Z" }),
        ];
        for (const run of ENGINES) {
          const { rows } = yield* run(
            `select distinct_id from events where timestamp >= ${name}(properties.trial_end)`,
            events,
            NEW_YORK,
          );
          expect(rows).toEqual([["d2"]]);
        }
      }),
  );
});
