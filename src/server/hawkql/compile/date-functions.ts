import type { Expr } from "../ast.ts";
import type { CompileEnv } from "./context.ts";
import { binary, call, cast, constant, fail } from "./context.ts";
import { startOf } from "./dates.ts";
import { clockOf } from "./move-clock.ts";
import type { Spec } from "./spec.ts";
import { need, zoneArg } from "./spec.ts";
import type { Lowered } from "./types.ts";
import { byteTy, lowered, secondsTy, serverTime, ty } from "./types.ts";
import { timeOfSeconds } from "./unix-seconds.ts";
import { startOfStep } from "./zoned.ts";

const MINUTE = 60;
const HOUR = 3600;
const DAY = 86_400;

export const datePart = (name: string, value: Expr): Expr =>
  call("date_part", constant(name), value);

export const wholeUnits = (seconds: Expr, size: number): Expr =>
  cast(
    call("floor", size === 1 ? seconds : binary("/", seconds, constant(size))),
    "BIGINT",
  );

const timeOf = (value: Lowered): Expr =>
  value.ty.base === "datetime" ? value.sql : cast(value.sql, "TIMESTAMP");

export const wallOf = (env: CompileEnv, value: Lowered, zone?: string): Expr =>
  value.ty.base === "datetime" ? clockOf(env, value, zone) : timeOf(value);

export const wordOf = (name: string, what: string, value: Lowered): string =>
  value.sql.kind === "constant" && typeof value.sql.value === "string"
    ? value.sql.value.toLowerCase()
    : fail("unsupported_syntax", `${name}() needs a constant ${what}.`);

export const isTime = ({ ty: { base } }: Lowered): boolean =>
  base === "datetime" || base === "date" || base === "null";

const TRUNC_UNITS: ReadonlyMap<string, { readonly asDate: boolean }> = new Map([
  ["second", { asDate: false }],
  ["minute", { asDate: false }],
  ["hour", { asDate: false }],
  ["day", { asDate: false }],
  ["week", { asDate: true }],
  ["month", { asDate: true }],
  ["quarter", { asDate: true }],
  ["year", { asDate: true }],
]);

const CLOCK_UNITS: ReadonlySet<string> = new Set(["second", "minute", "hour"]);

const withClock = (name: string, value: Lowered): Lowered =>
  value.ty.base === "datetime"
    ? value
    : fail("type_mismatch", `${name}() needs a date-time for this unit.`);

const inSteps = (name: string, step: number, value: Lowered): Lowered => {
  const time = withClock(name, value);
  return lowered(
    startOfStep(step, time.sql),
    { ...time.ty, ...secondsTy(time.ty.nullable) },
    [time],
  );
};

const startOfUnit = (
  env: CompileEnv,
  name: string,
  unit: string,
  value: Lowered,
  zone?: string,
): Lowered => {
  const options = zone === undefined ? {} : { zone };
  if (unit !== "second" && unit !== "minute") {
    return startOf(
      env,
      unit,
      CLOCK_UNITS.has(unit) ? withClock(name, value) : value,
      { asDate: TRUNC_UNITS.get(unit)?.asDate ?? false, ...options },
    );
  }
  const start = inSteps(name, unit === "second" ? 1 : MINUTE, value);
  return zone === undefined
    ? start
    : { ...start, ty: { ...start.ty, zone, showsOffset: true } };
};

const dateTrunc: Spec = {
  min: 2,
  max: 3,
  lower: (args, { state: { env } }) => {
    const unit = wordOf("dateTrunc", "unit", need(args, 0));
    return TRUNC_UNITS.has(unit)
      ? startOfUnit(env, "dateTrunc", unit, need(args, 1), zoneArg(args, 2))
      : fail(
          "unsupported_syntax",
          "dateTrunc() rounds to second, minute, hour, day, week, month, quarter or year.",
        );
  },
};

const minutes = (name: string, count: number): Spec => ({
  min: 1,
  max: 1,
  lower: (args) => inSteps(name, count * MINUTE, need(args, 0)),
});

const STEP_SECONDS: ReadonlyMap<string, number> = new Map([
  ["second", 1],
  ["minute", MINUTE],
]);

const toStartOfInterval: Spec = {
  min: 2,
  max: 2,
  lower: (args, { state: { env } }) => {
    const name = "toStartOfInterval";
    const interval = need(args, 1).sql;
    if (
      interval.kind !== "interval" ||
      interval.value.kind !== "constant" ||
      typeof interval.value.value !== "bigint"
    ) {
      return fail(
        "type_mismatch",
        `${name}() takes a time and an interval like INTERVAL 5 MINUTE.`,
      );
    }
    const count = Number(interval.value.value);
    const step = (STEP_SECONDS.get(interval.unit) ?? Number.NaN) * count;
    if (HOUR % step === 0) {
      return inSteps(name, step, need(args, 0));
    }
    return count === 1
      ? startOfUnit(env, name, interval.unit, need(args, 0))
      : fail(
          "unsupported_syntax",
          `${name}() takes one hour, day, week, month, quarter or year, or minutes or seconds that divide an hour evenly.`,
        );
  },
};

type Read = (wall: Expr) => Expr;

const partSpec = (
  name: string,
  read: Read,
  options: { readonly clock?: true; readonly byte?: true } = {},
): Spec => ({
  min: 1,
  max: 1,
  lower: (args, { state: { env } }) => {
    const value = need(args, 0);
    if (!isTime(value)) {
      return fail(
        "type_mismatch",
        `${name}() takes a date or a date-time; wrap text in toDateTime().`,
      );
    }
    const time = options.clock === true ? withClock(name, value) : value;
    return lowered(
      cast(read(wallOf(env, time)), "BIGINT"),
      options.byte === true
        ? byteTy(time.ty.nullable)
        : ty("integer", time.ty.nullable),
      [time],
    );
  },
});

const only =
  (part: string): Read =>
  (wall) =>
    datePart(part, wall);

const append =
  (read: Read, part: string): Read =>
  (wall) =>
    binary("+", binary("*", read(wall), constant(100)), datePart(part, wall));

const yearMonth = append(only("year"), "month");

const BYTE = { byte: true } as const;
const CLOCK = { clock: true, byte: true } as const;

const DATE_PART_SPECS: Readonly<Record<string, Spec>> = {
  toYear: partSpec("toYear", only("year")),
  toQuarter: partSpec("toQuarter", only("quarter"), BYTE),
  toMonth: partSpec("toMonth", only("month"), BYTE),
  toISOWeek: partSpec("toISOWeek", only("week"), BYTE),
  toDayOfYear: partSpec("toDayOfYear", only("doy")),
  toDayOfMonth: partSpec("toDayOfMonth", only("day"), BYTE),
  toDayOfWeek: partSpec(
    "toDayOfWeek",
    (wall) =>
      binary(
        "+",
        binary(
          "%",
          binary("+", cast(datePart("dow", wall), "BIGINT"), constant(6n)),
          constant(7n),
        ),
        constant(1n),
      ),
    BYTE,
  ),
  toHour: partSpec("toHour", only("hour"), CLOCK),
  toMinute: partSpec("toMinute", only("minute"), CLOCK),
  toSecond: partSpec(
    "toSecond",
    (wall) => call("floor", datePart("second", wall)),
    CLOCK,
  ),
  toYYYYMM: partSpec("toYYYYMM", yearMonth),
  toYYYYMMDD: partSpec("toYYYYMMDD", append(yearMonth, "day")),
};

export const timeAsNumber = (
  value: Lowered,
  type: "integer" | "float",
): Lowered => {
  const epoch = datePart("epoch", timeOf(value));
  const count =
    value.ty.base === "date" ? wholeUnits(epoch, DAY) : call("trunc", epoch);
  return lowered(
    type === "float" && value.ty.base === "datetime"
      ? epoch
      : cast(count, type === "float" ? "DOUBLE" : "BIGINT"),
    ty(type, value.ty.nullable),
    [value],
  );
};

const toUnixTimestamp: Spec = {
  min: 1,
  max: 1,
  lower: (args) => {
    const value = need(args, 0);
    return isTime(value)
      ? lowered(
          wholeUnits(datePart("epoch", timeOf(value)), 1),
          ty("integer", value.ty.nullable),
          [value],
        )
      : fail(
          "type_mismatch",
          "toUnixTimestamp() takes a date or a date-time; wrap text in toDateTime().",
        );
  },
};

const toUnixTimestamp64Milli: Spec = {
  min: 1,
  max: 1,
  lower: (args) => {
    const value = need(args, 0);
    if (value.ty.base !== "datetime" && value.ty.base !== "null") {
      return fail(
        "type_mismatch",
        "toUnixTimestamp64Milli() takes a date-time; wrap text in parseDateTimeBestEffort().",
      );
    }
    if (value.ty.wholeSeconds === true) {
      return fail(
        "type_mismatch",
        "toUnixTimestamp64Milli() takes a date-time with fractions of a second; for this one, use toUnixTimestamp() * 1000.",
      );
    }
    const micros = call(
      "round",
      binary("*", datePart("epoch", timeOf(value)), constant(1_000_000)),
    );
    return lowered(
      call("int_div", cast(micros, "BIGINT"), constant(1000n)),
      ty("integer", value.ty.nullable),
      [value],
    );
  },
};

const fromUnixTimestamp: Spec = {
  min: 1,
  max: 1,
  lower: (args) => {
    const value = need(args, 0);
    if (value.ty.base !== "integer") {
      return fail(
        "type_mismatch",
        "fromUnixTimestamp() takes a whole number; wrap a property in toInt().",
      );
    }
    const time = timeOfSeconds(value);
    return { ...time, ty: serverTime(time.ty) };
  },
};

const FORMATS: ReadonlyMap<string, string> = new Map([
  ["Y", "%Y"],
  ["y", "%y"],
  ["m", "%m"],
  ["M", "%B"],
  ["b", "%b"],
  ["d", "%d"],
  ["e", "%-d"],
  ["j", "%j"],
  ["W", "%A"],
  ["a", "%a"],
  ["u", "%u"],
  ["w", "%w"],
  ["V", "%V"],
  ["G", "%G"],
  ["H", "%H"],
  ["h", "%I"],
  ["I", "%I"],
  ["i", "%M"],
  ["S", "%S"],
  ["s", "%S"],
  ["p", "%p"],
  ["D", "%m/%d/%y"],
  ["F", "%Y-%m-%d"],
  ["r", "%I:%M %p"],
  ["R", "%H:%M"],
  ["T", "%H:%M:%S"],
  ["%", "%%"],
]);

const translated = (format: string): string =>
  format.replaceAll(
    /%(?<code>.?)/gsu,
    (whole: string, code: string) =>
      FORMATS.get(code) ??
      fail(
        "unsupported_syntax",
        `formatDateTime() doesn't support '${whole}' in its format.`,
      ),
  );

const formatDateTime: Spec = {
  min: 2,
  max: 3,
  lower: (args, { state: { env } }) => {
    const value = need(args, 0);
    const format = need(args, 1).sql;
    if (!isTime(value)) {
      return fail(
        "type_mismatch",
        "formatDateTime() takes a date or a date-time; wrap text in toDateTime().",
      );
    }
    if (format.kind !== "constant" || typeof format.value !== "string") {
      return fail(
        "unsupported_syntax",
        "formatDateTime() needs a constant format.",
      );
    }
    return lowered(
      call(
        "format_time",
        wallOf(env, value, zoneArg(args, 2)),
        constant(translated(format.value)),
      ),
      ty("string", value.ty.nullable),
      [value],
    );
  },
};

export const DATE_FUNCTION_SPECS: Readonly<Record<string, Spec>> = {
  ...DATE_PART_SPECS,
  toUnixTimestamp,
  toUnixTimestamp64Milli,
  fromUnixTimestamp,
  formatDateTime,
  dateTrunc,
  toStartOfInterval,
  toStartOfMinute: minutes("toStartOfMinute", 1),
  toStartOfFiveMinutes: minutes("toStartOfFiveMinutes", 5),
  toStartOfTenMinutes: minutes("toStartOfTenMinutes", 10),
  toStartOfFifteenMinutes: minutes("toStartOfFifteenMinutes", 15),
};
