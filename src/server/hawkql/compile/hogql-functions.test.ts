import { describe, expect, it } from "@effect/vitest";

import { compile } from "./index.ts";
import { compiled, ENV, rejection, sqlOf } from "./testing.ts";

describe("text that can't be a time or an event's UUID", () => {
  it.each([
    ["timestamp = ''", "invalid_date"],
    ["timestamp >= ' '", "invalid_date"],
    ["timestamp IN ('')", "invalid_date"],
    ["toDate(timestamp) = ''", "invalid_date"],
    ["uuid = 'abc'", "type_mismatch"],
    ["'' != uuid", "type_mismatch"],
    ["uuid IN ('abc')", "type_mismatch"],
  ])("is refused in %s", (condition, code) => {
    expect(rejection(`SELECT event FROM events WHERE ${condition}`)).toBe(code);
  });

  it.each([
    "toString(uuid) = 'abc'",
    "uuid LIKE '01%'",
    "uuid = '0193f6d2-7c1e-7000-8000-000000000001'",
    "if(event = 'a', uuid, event) = 'abc'",
  ])("is accepted in %s", (condition) => {
    expect(sqlOf(`SELECT event FROM events WHERE ${condition}`)).toContain(
      "SELECT",
    );
  });
});

describe("functions refuse what ClickHouse refuses or HawkQL can't match", () => {
  it.each([
    ["round(event)", "type_mismatch"],
    ["round(count(), -1)", "unsupported_syntax"],
    ["round(toFloat(properties.x), toInt(properties.d))", "unsupported_syntax"],
    ["round(toFloat(properties.x), 16)", "unsupported_syntax"],
    ["uniqIf(event)", "wrong_arity"],
    ["uniqIf(event, properties.plan)", "type_mismatch"],
    ["uniqIf(event, 256)", "type_mismatch"],
    ["countIf(event)", "type_mismatch"],
    ["countIf(length(event))", "type_mismatch"],
    ["countIf(-1)", "type_mismatch"],
    ["countIf(1.0)", "type_mismatch"],
    ["sumIf(1, toFloat(properties.x))", "type_mismatch"],
    ["avgIf(1, timestamp)", "type_mismatch"],
    ["minIf(event, toDate(timestamp))", "type_mismatch"],
    ["maxIf(event, properties.plan)", "type_mismatch"],
    ["if(length(event), 1, 2)", "type_mismatch"],
    ["if(event, 1, 2)", "type_mismatch"],
    ["multiIf(event = 'a', 1, length(event), 2, 3)", "type_mismatch"],
    ["avg(event)", "type_mismatch"],
    ["avgIf(properties.x, event = 'a')", "type_mismatch"],
    ["avg(properties)", "type_mismatch"],
    ["CASE WHEN length(event) THEN 1 ELSE 2 END", "type_mismatch"],
    ["CASE WHEN 256 THEN 1 ELSE 2 END", "type_mismatch"],
    ["if(1 + 1, 1, 2)", "type_mismatch"],
    ["if(if(event = 'a', 1, 256), 1, 2)", "type_mismatch"],
    ["if(toYear(timestamp), 1, 2)", "type_mismatch"],
    ["if(sum(1), 1, 2)", "type_mismatch"],
    ["abs(properties)", "type_mismatch"],
    ["abs(INTERVAL 1 DAY)", "type_mismatch"],
    ["abs(event)", "type_mismatch"],
    ["abs(timestamp)", "type_mismatch"],
    ["abs(toDate(timestamp))", "type_mismatch"],
    ["uniqIf(count(), true)", "syntax_error"],
    ["quantile(toFloat(properties.x))", "unsupported_syntax"],
    ["quantile(95)(toFloat(properties.x))", "unsupported_syntax"],
    [
      "quantile(toFloat(properties.l))(toFloat(properties.x))",
      "unsupported_syntax",
    ],
    ["quantile(0.5)(properties.x)", "type_mismatch"],
    ["quantile(0.5)(timestamp)", "type_mismatch"],
    ["quantile(0.5)(count())", "syntax_error"],
    ["quantile(0.5, 0.9)(toFloat(properties.x))", "unsupported_syntax"],
    ["trim(BOTH 'x' FROM event)", "unsupported_syntax"],
    ["toStartOfWeek(timestamp, 5)", "unsupported_syntax"],
    ["substring(event, 1)", "wrong_arity"],
    ["substring(event, 0, 2)", "unsupported_syntax"],
    ["substring(event, -3, 2)", "unsupported_syntax"],
    ["substring(event, toInt(properties.x), 2)", "unsupported_syntax"],
    ["left(event, -1)", "unsupported_syntax"],
    ["position(event, 'a', 3)", "wrong_arity"],
    ["position(timestamp, 'a')", "type_mismatch"],
    ["anyIf(event, properties.plan)", "type_mismatch"],
    ["intDiv(count(), 0)", "unsupported_syntax"],
    ["intDiv(count(), toInt(properties.x))", "unsupported_syntax"],
    ["intDiv(toFloat(properties.x), 2)", "type_mismatch"],
    ["fromUnixTimestamp(1.5)", "type_mismatch"],
    ["fromUnixTimestamp(properties.x)", "type_mismatch"],
    ["JSONHas(properties, 1)", "unsupported_syntax"],
    ["JSONHas(timestamp, 'a')", "type_mismatch"],
    ["lag(event)", "syntax_error"],
    ["lag(DISTINCT event) OVER (ORDER BY timestamp)", "unsupported_syntax"],
    ["lag(event, -1) OVER (ORDER BY timestamp)", "unsupported_syntax"],
    ["lagInFrame(event, 1, 0) OVER (ORDER BY timestamp)", "type_mismatch"],
    ["leadInFrame(event) OVER (ORDER BY timestamp)", "unsupported_syntax"],
    ["lead(event) OVER (PARTITION BY event)", "unsupported_syntax"],
    [
      "lagInFrame(event) OVER (ORDER BY timestamp ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)",
      "unsupported_syntax",
    ],
    [
      "lag(lag(event) OVER (ORDER BY timestamp)) OVER (ORDER BY timestamp)",
      "unsupported_syntax",
    ],
    [
      "lagInFrame(event) OVER (PARTITION BY project_id ORDER BY timestamp)",
      "reserved_field",
    ],
    ["replaceRegexpAll(event, 'a*', '-')", "unsupported_syntax"],
    ["replaceRegexpAll(event, '(', '-')", "unsupported_syntax"],
    ["replaceRegexpAll(event, 'a(?=b)', '-')", "unsupported_syntax"],
    ["replaceRegexpAll(event, '[[:alpha:]]', '-')", "unsupported_syntax"],
    [String.raw`replaceRegexpAll(event, '\\d', '-')`, "unsupported_syntax"],
    ["replaceRegexpAll(event, '(a)', '$1')", "unsupported_syntax"],
    ["replaceRegexpAll(event, distinct_id, '-')", "unsupported_syntax"],
    ["count(0.5)(event)", "unsupported_syntax"],
    ["quantile(0.5)(toFloat(properties.x)) OVER ()", "unsupported_syntax"],
    ["dateDiff('fortnight', timestamp, now())", "unsupported_syntax"],
    ["dateDiff('w', timestamp, now())", "unsupported_syntax"],
    ["dateDiff(event, timestamp, now())", "unsupported_syntax"],
    ["dateDiff('day', properties.at, now())", "type_mismatch"],
    [
      "dateDiff('day', toTimeZone(timestamp, 'Asia/Tokyo'), now())",
      "unsupported_syntax",
    ],
    [
      "toStartOfHour(toTimeZone(timestamp, 'Australia/Lord_Howe'))",
      "unsupported_syntax",
    ],
    [
      "dateDiff('hour', toDate(timestamp), toTimeZone(timestamp, 'America/New_York'))",
      "unsupported_syntax",
    ],
    ["dateDiff('day', timestamp, now(), 'Nowhere')", "invalid_timezone"],
    ["dateTrunc('days', timestamp)", "unsupported_syntax"],
    ["dateTrunc(event, timestamp)", "unsupported_syntax"],
    ["dateTrunc('hour', toDate(timestamp))", "type_mismatch"],
    ["dateTrunc('day', properties.at)", "type_mismatch"],
    ["toStartOfFiveMinutes(toDate(timestamp))", "type_mismatch"],
    ["toStartOfInterval(timestamp, INTERVAL 7 MINUTE)", "unsupported_syntax"],
    ["toStartOfInterval(timestamp, INTERVAL 2 DAY)", "unsupported_syntax"],
    ["toStartOfInterval(timestamp, INTERVAL 0 MINUTE)", "unsupported_syntax"],
    ["toStartOfInterval(timestamp, 5)", "type_mismatch"],
    ["toHour(toDate(timestamp))", "type_mismatch"],
    ["toYear(properties.at)", "type_mismatch"],
    ["toUnixTimestamp(properties.at)", "type_mismatch"],
    ["toUnixTimestamp64Milli(properties.at)", "type_mismatch"],
    ["toUnixTimestamp64Milli('2026-12-01 00:00:00')", "type_mismatch"],
    ["toUnixTimestamp64Milli(toDate(timestamp))", "type_mismatch"],
    ["toUnixTimestamp64Milli(1)", "type_mismatch"],
    ["toUnixTimestamp64Milli(toStartOfHour(timestamp))", "type_mismatch"],
    ["toUnixTimestamp64Milli(toDateTime(timestamp))", "type_mismatch"],
    [
      "toUnixTimestamp64Milli(toDateTime('2026-12-01 00:00:00'))",
      "type_mismatch",
    ],
    ["toUnixTimestamp64Milli(timestamp, 'UTC')", "wrong_arity"],
    ["parseDateTimeBestEffort(timestamp)", "type_mismatch"],
    ["parseDateTimeBestEffort(toDate(timestamp))", "type_mismatch"],
    ["parseDateTimeBestEffort(1700000000)", "type_mismatch"],
    ["parseDateTimeBestEffort(1700000000.5)", "type_mismatch"],
    ["parseDateTimeBestEffort(event = 'a')", "type_mismatch"],
    ["parseDateTimeBestEffort('soon')", "invalid_date"],
    ["parseDateTimeBestEffortOrNull('soon')", "invalid_date"],
    ["parseDateTimeBestEffort('2026-12-01', 'Nowhere')", "invalid_timezone"],
    ["parseDateTimeBestEffort('2026-12-01', 'UTC', 3)", "wrong_arity"],
    ["greatest(event, 1)", "type_mismatch"],
    ["least(timestamp, toDate(timestamp))", "type_mismatch"],
    ["greatest(1)", "wrong_arity"],
    ["toBool(timestamp)", "type_mismatch"],
    ["formatDateTime(timestamp, '%Y %f')", "unsupported_syntax"],
    ["formatDateTime(timestamp, '100%')", "unsupported_syntax"],
    ["formatDateTime(timestamp, event)", "unsupported_syntax"],
    ["formatDateTime(properties.at, '%Y')", "type_mismatch"],
  ])("%s is %s", (call, code) => {
    expect(rejection(`SELECT ${call} FROM events`)).toBe(code);
  });
});

describe("a date can't be compared with text that has a time", () => {
  it.each([
    "toDate(timestamp) = '2026-03-01 00:00:00'",
    "toDate(timestamp) != '2026-03-01T09:00:00Z'",
    "'2026-03-01 09:30' > toDate(timestamp)",
    "toDate(timestamp) IN ('2026-03-01', '2026-03-02 00:00:00')",
    "toDate(timestamp) BETWEEN '2026-03-01' AND '2026-03-02 00:00:00'",
    "toStartOfMonth(timestamp) = '2026-03-01 00:00:00'",
  ])("%s is refused", (where) => {
    expect(rejection(`SELECT 1 FROM events WHERE ${where}`)).toBe(
      "type_mismatch",
    );
  });

  it("but a date-time can", () => {
    expect(
      sqlOf(
        "SELECT 1 FROM events WHERE toStartOfDay(timestamp) = '2026-03-01 00:00:00'",
      ),
    ).toContain("2026-03-01 00:00:00");
  });
});

describe("a small whole number is a condition, true unless it's 0", () => {
  it.each([
    ["countIf(2)", "countIf(true)"],
    ["countIf(0)", "countIf(false)"],
    ["if(255, 1, 2)", "if(true, 1, 2)"],
    ["CASE WHEN 1 THEN 1 ELSE 2 END", "CASE WHEN true THEN 1 ELSE 2 END"],
    ["countIf(toHour(timestamp))", "countIf(toHour(timestamp) != 0)"],
    ["countIf(if(event = 'a', 1, 0))", "countIf(if(event = 'a', 1, 0) != 0)"],
    [
      "uniqIf(event, length(event) % 2)",
      "uniqIf(event, length(event) % 2 != 0)",
    ],
  ])("%s compiles to %s", (number, condition) => {
    expect(sqlOf(`SELECT ${number} FROM events`)).toBe(
      sqlOf(`SELECT ${condition} FROM events`),
    );
  });
});

it("keeps a pattern whose group has a name outside ASCII", () => {
  const pattern = "(?<café>[a-z]+)";
  expect(
    sqlOf(`SELECT replaceRegexpAll(event, '${pattern}', '-') FROM events`),
  ).toContain(pattern);
});

it("checks a pattern with many repeats quickly", () => {
  const pattern = "(?:a*|b*){28}x";
  expect(
    sqlOf(`SELECT replaceRegexpAll(event, '${pattern}', '-') FROM events`),
  ).toContain(pattern);
});

it("says that a condition is missing", () => {
  expect(
    compile("SELECT if(length(event), 1, 2) FROM events", ENV),
  ).toMatchObject({
    failure: {
      status: 400,
      message:
        "if() takes a condition, such as event = 'signup' or properties.paid = true.",
    },
  });
});

describe("LIMIT … BY refuses what it can't match", () => {
  it.each([
    ["DISTINCT event", "1 BY event"],
    ["event", "1 BY 1"],
    ["event", "0 BY event"],
    ["event, row_number() OVER () AS seen", "1 BY seen"],
  ])("%s with LIMIT %s", (columns, limit) => {
    expect(rejection(`SELECT ${columns} FROM events LIMIT ${limit}`)).toMatch(
      /unsupported_syntax|limit_too_large/u,
    );
  });
});

describe("[] can't reach past a project's own properties", () => {
  it.each([
    ["events['team_id']", "unknown_field"],
    ["events['project_id']", "unknown_field"],
    ["e['project_id']", "reserved_field"],
    ["e.project_id['x']", "reserved_field"],
    ["project_id['x']", "reserved_field"],
    ["event['x']", "unknown_field"],
    ["person['properties']", "unsupported_field"],
    ["properties[event]", "unsupported_syntax"],
    ["properties[1]", "unsupported_syntax"],
    ["toString(properties)['x']", "unsupported_syntax"],
  ])("%s is %s", (read, code) => {
    expect(rejection(`SELECT ${read} FROM events AS e`)).toBe(code);
  });

  it("reads the same SQL as the dotted form", () => {
    expect(sqlOf("SELECT properties['project_id'] FROM events")).toBe(
      sqlOf("SELECT properties.project_id FROM events"),
    );
  });
});

describe("PostHog's other names for a function", () => {
  it.each([
    ["toInt64(properties.x)", "toInt(properties.x)"],
    ["toInt64OrNull(properties.x)", "toInt(properties.x)"],
    ["toIntOrNull(properties.x)", "toInt(properties.x)"],
    ["toFloat64(properties.x)", "toFloat(properties.x)"],
    ["toFloat64OrNull(properties.x)", "toFloat(properties.x)"],
    ["toFloatOrNull(properties.x)", "toFloat(properties.x)"],
    ["toTimezone(timestamp, 'UTC')", "toTimeZone(timestamp, 'UTC')"],
    [
      "parseDateTimeBestEffortOrNull(properties.x)",
      "parseDateTimeBestEffort(properties.x)",
    ],
    ["parseDateTimeBestEffort(properties.x)", "toDateTime(properties.x)"],
    [
      "parseDateTimeBestEffort(properties.x, 'Asia/Tokyo')",
      "toDateTime(properties.x, 'Asia/Tokyo')",
    ],
  ])("%s is %s", (name, same) => {
    expect(sqlOf(`SELECT ${name} FROM events`)).toBe(
      sqlOf(`SELECT ${same} FROM events`),
    );
  });
});

describe("person fields on events", () => {
  it("reads person.id as the event's person_id", () => {
    expect(
      sqlOf("SELECT uniq(person.id), uniq(e.person.id) FROM events AS e"),
    ).toBe(sqlOf("SELECT uniq(person_id), uniq(e.person_id) FROM events AS e"));
  });

  it.each([
    "person.properties.email",
    "person.properties['email']",
    "e.person.properties.email",
    "group_0.properties.name",
    "person.created_at",
  ])("refuses %s, which lives outside the event", (field) => {
    expect(rejection(`SELECT ${field} FROM events AS e`)).toBe(
      "unsupported_field",
    );
  });
});

describe("PostHog's function spellings of operators", () => {
  it.each([
    ["and(event = 'a', event != 'b')", "event = 'a' AND event != 'b'"],
    [
      "and(or(event = 'a', event = 'b'), event != 'c')",
      "(event = 'a' OR event = 'b') AND event != 'c'",
    ],
    ["equals(event, 'a')", "event = 'a'"],
    ["notEquals(event, 'a')", "event != 'a'"],
    ["less(timestamp, now())", "timestamp < now()"],
    ["lessOrEquals(timestamp, now())", "timestamp <= now()"],
    ["greater(timestamp, now())", "timestamp > now()"],
    ["greaterOrEquals(timestamp, now())", "timestamp >= now()"],
    [
      "and(greaterOrEquals(timestamp, '2026-12-01'), timestamp < '2026-12-02')",
      "timestamp >= '2026-12-01' AND timestamp < '2026-12-02'",
    ],
  ])("%s compiles to the same query and time range", (called, written) => {
    expect(compiled(`SELECT count() FROM events WHERE ${called}`)).toEqual(
      compiled(`SELECT count() FROM events WHERE ${written}`),
    );
  });
});
