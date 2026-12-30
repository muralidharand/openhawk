import { beforeAll, describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { loadParser } from "../../cloud/sql/check-query.ts";
import type { PropertyType } from "../../property-types/property-types.ts";
import { EMPTY_LAYOUT } from "../hawkql/compile/index.ts";
import { compiled, rejection, sqlOf } from "../hawkql/compile/testing.ts";
import { R2_SQL } from "../hawkql/engines/r2-sql.ts";
import { runInMemory } from "./duckdb-memory.ts";
import { record, values } from "./hogql-values.ts";
import { runOnStandIn } from "./query-stand-in.ts";

beforeAll(() => loadParser());

const EVENTS = [
  { name: "a", due: "2026-12-15" },
  { name: "b", due: "2026-12-15T10:20:30Z" },
  { name: "c", due: "2026-12-15 09:00:00", text: "2026-12-15T09:00:00Z" },
  { name: "d", due: "2026-12-15T10:20:30+02:00", text: "soon" },
  { name: "e", due: 1_797_318_000 },
  { name: "f", due: "12/15/2026" },
  { name: "g", due: "soon", text: "2026-12-15" },
  { name: "h", due: "" },
  { name: "i" },
  { name: "j", due: "2025-03-01" },
].map((properties, index) => record(index + 1, properties));

const propertyTypes = new Map<string, PropertyType>([
  ["due", "DateTime"],
  ["name", "String"],
  ["text", "String"],
]);
const env = { layout: { ...EMPTY_LAYOUT, propertyTypes } };

const ENGINES = [
  ["R2 SQL's stand-in", runOnStandIn],
  ["DuckDB", runInMemory],
] as const;

const plain = (value: unknown) =>
  typeof value === "string" ? value.replace(/(?:\.0+)?Z$/u, "") : value;

it("parseDateTimeBestEffort refuses a property that is already a date", () => {
  expect(
    rejection(
      "SELECT parseDateTimeBestEffort(properties.due) FROM events",
      env,
    ),
  ).toBe("type_mismatch");
  expect(
    sqlOf("SELECT parseDateTimeBestEffort(properties.text) FROM events", env),
  ).toBe(sqlOf("SELECT toDateTime(properties.text) FROM events", env));
});

describe.each(ENGINES)("date properties on %s", (_name, run) => {
  const answer = (query: string) =>
    Effect.gen(function* () {
      const { rows } = yield* run(query, EVENTS, { env });
      return rows.map((row) => row.map((value) => plain(value)));
    });

  it.effect.each([
    [
      "properties.due",
      [
        "2026-12-15T00:00:00",
        "2026-12-15T10:20:30",
        "2026-12-15T09:00:00",
        "2026-12-15T08:20:30",
        "2026-12-15T07:00:00",
        "2026-12-15T00:00:00",
        null,
        null,
        null,
        "2025-03-01T00:00:00",
      ],
    ],
    [
      "toDate(properties.due)",
      [
        ...Array.from({ length: 6 }, () => "2026-12-15"),
        null,
        null,
        null,
        "2025-03-01",
      ],
    ],
    [
      "toString(properties.due)",
      [
        "2026-12-15 00:00:00.000000",
        "2026-12-15 10:20:30.000000",
        "2026-12-15 09:00:00.000000",
        "2026-12-15 08:20:30.000000",
        "2026-12-15 07:00:00.000000",
        "2026-12-15 00:00:00.000000",
        null,
        null,
        null,
        "2025-03-01 00:00:00.000000",
      ],
    ],
    [
      "JSONExtractString(properties, 'due')",
      [
        "2026-12-15",
        "2026-12-15T10:20:30Z",
        "2026-12-15 09:00:00",
        "2026-12-15T10:20:30+02:00",
        "1797318000",
        "12/15/2026",
        "soon",
        "",
        "",
        "2025-03-01",
      ].map((text) => plain(text)),
    ],
  ] as const)("%s", ([value, expected]) =>
    Effect.gen(function* () {
      const rows = yield* answer(
        `select ${value} from events order by properties.name`,
      );
      expect(rows.flat()).toEqual(expected);
    }),
  );

  it.effect("sort by time, whatever form they were sent in", () =>
    Effect.gen(function* () {
      const rows = yield* answer(
        "select properties.name from events order by properties.due, properties.name",
      );
      expect(rows.flat().join("")).toBe("jafedcbghi");
      expect(
        yield* answer(
          "select min(properties.due), max(properties.due), uniq(properties.due) from events",
        ),
      ).toEqual([["2025-03-01T00:00:00", "2026-12-15T10:20:30", 6]]);
    }),
  );

  it.effect.each([
    ["properties.due < '2026-12-15 08:00:00'", "aefj"],
    ["properties.due >= '2026-12-15'", "abcdef"],
    ["'2026-12-15' > properties.due", "j"],
    ["properties.due = '2026-12-15'", "af"],
    ["properties.due = '2026-12-15T10:20:30Z'", "b"],
    ["properties.due != '2026-12-15'", "bcdeghij"],
    ["properties.due in ('2026-12-15', '2025-03-01')", "afj"],
    ["properties.due in ('', '2026-12-15')", "af"],
    ["properties.due between '2026-12-15' and '2026-12-15 08:00:00'", "aef"],
    ["properties.due = ''", "h"],
    ["'' = properties.due", "h"],
    ["properties.due != ''", "abcdefgij"],
    ["properties.due is null", "ghi"],
    ["properties.due = properties.text", "chi"],
    ["properties.due < timestamp", "abcdefj"],
    ["toFloat(properties.due) > 1000", "e"],
    ["toDate(properties.due) = '2025-03-01'", "j"],
  ] as const)("%s finds %s", ([condition, expected]) =>
    Effect.gen(function* () {
      const rows = yield* answer(
        `select properties.name from events where ${condition} order by properties.name`,
      );
      expect(rows.flat().join("")).toBe(expected);
    }),
  );

  it.effect("become null when they can't be read, and never stop a query", () =>
    Effect.gen(function* () {
      const sent = [
        "2026-13-45",
        "2026-02-30",
        "0000-00-00",
        "2026-12-15T25:00:00Z",
        "99999999999999999999",
        1e300,
        -5,
        true,
        null,
        [1],
        { key: 1 },
      ];
      const { rows } = yield* run(
        "select properties.due from events where properties.due is null or properties.due > '2020-01-01'",
        values("due", sent),
        { env },
      );
      expect(rows).toEqual(sent.map(() => [null]));
    }),
  );

  it.effect("read a time without an offset on the project's clock", () =>
    Effect.gen(function* () {
      const { rows } = yield* run(
        "select properties.due from events where properties.due >= '2026-12-15' order by properties.due",
        values("due", ["2026-12-15T06:00:00Z", "2026-12-15", "2026-12-14"]),
        { env: { ...env, timezone: "America/New_York" } },
      );
      expect(rows.flat().map((value) => plain(value))).toEqual([
        "2026-12-15T05:00:00",
        "2026-12-15T06:00:00",
      ]);
    }),
  );
});

describe("date properties", () => {
  it.each([
    ["properties.due = 'soon'", "invalid_date"],
    ["properties.due < ''", "invalid_date"],
    ["properties.due like '2026%'", "type_mismatch"],
    ["lower(properties.due) = 'soon'", "type_mismatch"],
    ["ifNull(properties.due, 'none') = 'none'", "type_mismatch"],
  ])("%s is refused", (condition, code) => {
    expect(
      rejection(`select count() from events where ${condition}`, env),
    ).toBe(code);
  });

  it("say how to compare the text that was sent", () => {
    expect(() =>
      sqlOf("select 1 from events where properties.due = '12/15/2026'", env),
    ).toThrow("JSONExtractString(properties, 'due')");
  });

  it("are read once per event, however often a query uses them", () => {
    const { early } = compiled(
      "select properties.due, count() from events where properties.due > '2026-01-01' group by properties.due order by properties.due",
      env,
    );
    expect(early?.values.length).toBe(1);
    expect(early?.sql).not.toContain("json_as_text");
  });

  it("fit in one query, ten at a time", () => {
    const names = Array.from({ length: 10 }, (_unused, index) => `at_${index}`);
    const read = names.map((name) => `properties.${name}`).join(", ");
    const { early } = compiled(
      `select ${read}, count() from events group by ${read} order by ${read}`,
      {
        timezone: "America/New_York",
        layout: {
          ...EMPTY_LAYOUT,
          propertyTypes: new Map(names.map((name) => [name, "DateTime"])),
        },
      },
    );
    expect(early?.values.length).toBe(10);
  });

  it("fit in one query on R2 SQL", () => {
    for (const timezone of ["UTC", "America/New_York"]) {
      const sql = sqlOf(
        "select properties.due, count() from events where properties.due > '2026-01-01' group by properties.due order by properties.due",
        { ...env, timezone },
      );
      expect(R2_SQL.accepts(sql)).toBe(true);
      expect(sql.length).toBeLessThan(100_000);
    }
  });
});
