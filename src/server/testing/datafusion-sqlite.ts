import type { DatabaseSync } from "node:sqlite";

import { registerArrayFunctions } from "./array-functions-sqlite.ts";
import { booleansAsWords } from "./boolean-text-sqlite.ts";
import { besideBooleans, registerBooleans } from "./booleans-sqlite.ts";
import { textOf } from "./decimal-text.ts";
import { checkFilteredAggregates } from "./filtered-aggregates.ts";
import { proofFailure, utc6 } from "./identity-build-sql.ts";
import { registerLike } from "./like-sqlite.ts";
import type { SqlValue } from "./shift-sqlite.ts";
import { shifted, UNIT_MS } from "./shift-sqlite.ts";
import { closing, opening, operandStart } from "./sql-spans.ts";
import { changesOfZone, registerZones } from "./zone-sqlite.ts";

const casts = (sql: string): string => {
  let out = sql;
  for (let at = out.lastIndexOf("CAST("); at >= 0;) {
    const end = closing(out, at + 4);
    const inner = out.slice(at + 5, end - 1);
    if (inner.endsWith(" AS DATE")) {
      out = `${out.slice(0, at)}date(${inner.slice(0, -8)})${out.slice(end)}`;
    } else if (inner.endsWith(" AS VARCHAR")) {
      out = `${out.slice(0, at)}oh_text(${inner.slice(0, -11)})${out.slice(end)}`;
    } else if (/[)"] AS TIMESTAMP$/u.test(inner)) {
      out = `${out.slice(0, at)}oh_timestamp(${inner.slice(0, -13)})${out.slice(end)}`;
    }
    at = at === 0 ? -1 : out.lastIndexOf("CAST(", at - 1);
  }
  return out;
};

const INTERVAL =
  / (?<sign>[+-]) INTERVAL '(?<count>\d+) (?<unit>seconds|minutes|hours|days|months|years)'/u;

const intervals = (sql: string): string => {
  let out = sql;
  for (let found = INTERVAL.exec(out); found; found = INTERVAL.exec(out)) {
    const start = operandStart(out, found.index);
    const count = found.groups?.["count"] ?? "";
    const unit = found.groups?.["unit"] ?? "";
    const sign = found.groups?.["sign"] === "-" ? "-" : "";
    out = `${out.slice(0, start)}oh_shift(${out.slice(start, found.index)}, ${sign}${count}, '${unit}')${out.slice(found.index + found[0].length)}`;
  }
  return out;
};

const FLOAT_REMAINDER = / % (?<divisor>\d+\.\d+)\)/u;

const remainders = (sql: string): string => {
  let out = sql;
  for (
    let found = FLOAT_REMAINDER.exec(out);
    found;
    found = FLOAT_REMAINDER.exec(out)
  ) {
    const start = operandStart(out, found.index);
    const divisor = found.groups?.["divisor"] ?? "";
    out = `${out.slice(0, start)}oh_mod(${out.slice(start, found.index)}, ${divisor}))${out.slice(found.index + found[0].length)}`;
  }
  return out;
};

const subscriptAt = (sql: string): number => {
  for (const { 0: found, index } of sql.matchAll(
    /'(?:''|[^'])*'|"(?:""|[^"])*"|\)\[/gu,
  )) {
    if (found === ")[") {
      return index;
    }
  }
  return -1;
};

const subscripts = (sql: string): string => {
  let out = sql;
  for (let at = subscriptAt(out); at >= 0; at = subscriptAt(out)) {
    const start = opening(out, at + 1);
    const end = closing(out, at + 1);
    out = `${out.slice(0, start)}oh_at(${out.slice(start, at + 1)}, ${out.slice(at + 2, end - 1)})${out.slice(end)}`;
  }
  return out;
};

const DEFAULT_NULLS: Readonly<Record<string, string>> = {
  ASC: " ASC NULLS LAST",
  DESC: " DESC NULLS FIRST",
};

const nullOrder = (sql: string): string =>
  sql.replaceAll(
    /'(?:''|[^'])*'|"(?:""|[^"])*"| (?<direction>ASC|DESC)\b(?! NULLS)/gu,
    (match: string, direction: string | undefined) =>
      direction === undefined ? match : (DEFAULT_NULLS[direction] ?? match),
  );

const UNION_MEMBER =
  /'(?:''|[^'])*'|"(?:""|[^"])*"|(?<=(?<later>\bUNION ALL\s*)|(?:^|(?<!\w)\(|\))\s*)\((?=[\s(]*(?:SELECT|WITH)\b)/gu;

const unionMembers = (sql: string): string =>
  sql.replaceAll(
    UNION_MEMBER,
    (match: string, later: string | undefined, index: number) =>
      match === "(" &&
      (later !== undefined ||
        /^\s*(?:UNION ALL|ORDER BY|LIMIT|OFFSET)\b/u.test(
          sql.slice(closing(sql, index)),
        ))
        ? "SELECT * FROM ("
        : match,
  );

export const dataFusionForSqlite = (compiled: string): string => {
  const sql = unionMembers(compiled);
  checkFilteredAggregates(sql);
  return nullOrder(
    subscripts(
      remainders(
        intervals(
          casts(
            changesOfZone(
              besideBooleans(booleansAsWords(proofFailure(sql)), operandStart),
            ),
          ),
        ),
      ),
    ),
  )
    .replaceAll("CAST('NaN' AS DOUBLE)", "NULL")
    .replaceAll(/\bdate_bin\(INTERVAL /gu, "date_bin(")
    .replaceAll(/\blast_value\(/gu, "oh_last_value(")
    .replaceAll(/\barray_agg\(/gu, "json_group_array(")
    .replaceAll(" ILIKE ", " GLOB ");
};

const dayOfYear = (date: Date) =>
  Math.floor(
    (date.getTime() - Date.UTC(date.getUTCFullYear(), 0, 1)) / 86_400_000,
  ) + 1;

const isoThursday = (date: Date) => {
  const thursday = new Date(date);
  thursday.setUTCDate(date.getUTCDate() + 3 - ((date.getUTCDay() + 6) % 7));
  return thursday;
};

const DATE_PARTS: Readonly<Record<string, (date: Date) => number>> = {
  epoch: (date) => date.getTime() / 1000,
  year: (date) => date.getUTCFullYear(),
  quarter: (date) => Math.floor(date.getUTCMonth() / 3) + 1,
  month: (date) => date.getUTCMonth() + 1,
  week: (date) => Math.ceil(dayOfYear(isoThursday(date)) / 7),
  doy: (date) => dayOfYear(date),
  day: (date) => date.getUTCDate(),
  dow: (date) => date.getUTCDay(),
  hour: (date) => date.getUTCHours(),
  minute: (date) => date.getUTCMinutes(),
  second: (date) => date.getUTCSeconds() + date.getUTCMilliseconds() / 1000,
};

const two = (value: number) => String(value).padStart(2, "0");
const nameIn = (date: Date, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(
    date,
  );

const CHAR_PARTS = new Map<string, (date: Date) => string>([
  ["Y", (date) => String(date.getUTCFullYear())],
  ["y", (date) => two(date.getUTCFullYear() % 100)],
  ["m", (date) => two(date.getUTCMonth() + 1)],
  ["B", (date) => nameIn(date, { month: "long" })],
  ["b", (date) => nameIn(date, { month: "short" })],
  ["d", (date) => two(date.getUTCDate())],
  ["-d", (date) => String(date.getUTCDate())],
  ["j", (date) => String(dayOfYear(date)).padStart(3, "0")],
  ["A", (date) => nameIn(date, { weekday: "long" })],
  ["a", (date) => nameIn(date, { weekday: "short" })],
  ["u", (date) => String(((date.getUTCDay() + 6) % 7) + 1)],
  ["w", (date) => String(date.getUTCDay())],
  ["V", (date) => two(Math.ceil(dayOfYear(isoThursday(date)) / 7))],
  ["G", (date) => String(isoThursday(date).getUTCFullYear())],
  ["H", (date) => two(date.getUTCHours())],
  ["I", (date) => two(((date.getUTCHours() + 11) % 12) + 1)],
  ["M", (date) => two(date.getUTCMinutes())],
  ["S", (date) => two(date.getUTCSeconds())],
  ["p", (date) => (date.getUTCHours() < 12 ? "AM" : "PM")],
  [
    ".6f",
    (date) => `.${String(date.getUTCMilliseconds()).padStart(3, "0")}000`,
  ],
  ["%", () => "%"],
]);

const charOf = (date: Date, format: string) =>
  format.replaceAll(/%(?<code>\.6f|-?.)/gu, (whole: string, code: string) => {
    const part = CHAR_PARTS.get(code);
    if (part === undefined) {
      throw new Error(`to_char format ${whole}`);
    }
    return part(date);
  });

const clockStart = (ms: number) => (date: Date) =>
  new Date(Math.floor(date.getTime() / ms) * ms);
const monthStart = (months: number) => (date: Date) =>
  new Date(
    Date.UTC(
      date.getUTCFullYear(),
      Math.floor(date.getUTCMonth() / months) * months,
    ),
  );

const DATE_STARTS: Readonly<Record<string, (date: Date) => Date>> = {
  second: clockStart(1000),
  minute: clockStart(60_000),
  hour: clockStart(3_600_000),
  day: clockStart(86_400_000),
  week: (date) =>
    new Date(
      Date.UTC(
        date.getUTCFullYear(),
        date.getUTCMonth(),
        date.getUTCDate() - ((date.getUTCDay() + 6) % 7),
      ),
    ),
  month: monthStart(1),
  quarter: monthStart(3),
  year: monthStart(12),
};

const jsonArray = (value: SqlValue): unknown[] | null => {
  if (value === null) {
    return null;
  }
  const parsed: unknown = JSON.parse(String(value));
  return Array.isArray(parsed) ? parsed : null;
};

const characters = (value: SqlValue): readonly string[] =>
  String(value).match(/./gsu) ?? [];

const boolOr = {
  start: null,
  step: (seen: SqlValue, value: SqlValue) =>
    value === null ? seen : Number(Number(seen) === 1 || Number(value) !== 0),
};

export const registerDataFusion = (db: DatabaseSync) => {
  registerLike(db);
  registerBooleans(db);
  db.function(
    "oh_text",
    { deterministic: true, useBigIntArguments: true },
    textOf,
  );
  db.function("regexp_like", { varargs: true }, (text, pattern, flags) =>
    text === null || pattern === null
      ? null
      : Number(
          new RegExp(
            String(flags ?? "").includes("s")
              ? String(pattern)
              : String(pattern).replaceAll(String.raw`\\`, ""),
            `${String(flags ?? "")}u`,
          ).test(String(text)),
        ),
  );
  db.function("translate", (value, from, to) => {
    const [wanted, given] = [characters(from), characters(to)];
    return value === null
      ? null
      : characters(value)
          .map((one) =>
            wanted.includes(one) ? (given[wanted.indexOf(one)] ?? "") : one,
          )
          .join("");
  });
  db.function(
    "regexp_replace",
    { varargs: true },
    (value, pattern, replacement, flags) =>
      value === null
        ? null
        : String(value).replace(
            new RegExp(
              String(pattern).replace(/^\(\?s\)/u, ""),
              flags === "g" ? "gsu" : "su",
            ),
            String(replacement).replaceAll(
              /\$\{(?<group>\d)\}/gu,
              (_found, group: string) => (group === "0" ? "$&" : `$${group}`),
            ),
          ),
  );
  db.function("to_char", (value, format) =>
    value === null ? null : charOf(new Date(String(value)), String(format)),
  );
  db.function("date_part", (unit, value) => {
    const part = DATE_PARTS[String(unit)];
    if (part === undefined) {
      throw new Error(`date_part unit ${String(unit)}`);
    }
    return value === null ? null : part(new Date(String(value)));
  });
  db.function("date_trunc", (unit, value) => {
    const start = DATE_STARTS[String(unit)];
    if (start === undefined) {
      throw new Error(`date_trunc unit ${String(unit)}`);
    }
    return value === null
      ? null
      : start(new Date(String(value)))
          .toISOString()
          .replace("Z", "000Z");
  });
  db.function("date_bin", (step, value, origin) => {
    const [count, unit = ""] = String(step).split(" ");
    const size = Number(count) * (UNIT_MS[unit] ?? Number.NaN);
    if (Date.parse(String(origin)) !== 0) {
      throw new Error(`date_bin origin ${String(origin)}`);
    }
    return value === null
      ? null
      : clockStart(size)(new Date(String(value)))
          .toISOString()
          .replace("Z", "000Z");
  });
  db.function("decode", { varargs: true }, (value) =>
    value === null
      ? null
      : new TextDecoder("utf-8", { fatal: true }).decode(
          Buffer.from(String(value), "hex"),
        ),
  );
  db.function("strpos", (value, wanted) => {
    if (value === null || wanted === null) {
      return null;
    }
    const at = String(value).indexOf(String(wanted));
    return at === -1 ? 0 : characters(String(value).slice(0, at)).length + 1;
  });
  db.function("left", (value, count) =>
    value === null ? null : characters(value).slice(0, Number(count)).join(""),
  );
  db.function("right", (value, count) => {
    const all = characters(value);
    return value === null
      ? null
      : all.slice(Math.max(0, all.length - Number(count))).join("");
  });
  db.function("json_contains", { varargs: true }, (value, ...keys) => {
    let inner: unknown;
    try {
      inner = JSON.parse(String(value));
    } catch {
      return 0;
    }
    for (const key of keys) {
      if (
        typeof inner !== "object" ||
        inner === null ||
        !Object.hasOwn(inner, String(key))
      ) {
        return 0;
      }
      inner = Object.entries(inner).find(([name]) => name === key)?.[1];
    }
    return 1;
  });
  db.function("to_timestamp_seconds", (value) =>
    value === null
      ? null
      : utc6(new Date(Number(value) * 1000).toISOString().replace("Z", "000Z")),
  );
  db.function("starts_with", (text, start) =>
    text === null || start === null
      ? null
      : Number(String(text).startsWith(String(start))),
  );
  db.function("isnan", (value) => Number(value === null));
  db.function("oh_mod", (left, right) =>
    left === null || right === null ? null : Number(left) % Number(right),
  );
  db.function("oh_shift", shifted);
  registerZones(db);
  registerArrayFunctions(db);
  db.function("cardinality", (value) => {
    const items = jsonArray(value);
    return items === null ? null : BigInt(items.length);
  });
  db.function("oh_at", (value, index) => {
    const place = Number(index);
    const item = jsonArray(value)?.at(
      place > 0 ? place - 1 : place || Infinity,
    );
    return typeof item === "string" || typeof item === "number" ? item : null;
  });
  db.aggregate("bool_or", boolOr);
  db.aggregate("median", {
    start: "[]",
    step: (seen: SqlValue, value: SqlValue) =>
      value === null
        ? seen
        : JSON.stringify([...(jsonArray(seen) ?? []), Number(value)]),
    result: (seen: SqlValue) => {
      const sorted = (jsonArray(seen) ?? [])
        .map(Number)
        .toSorted((left, right) => left - right);
      const middle = (sorted.length - 1) / 2;
      const low = sorted[Math.floor(middle)];
      const high = sorted[Math.ceil(middle)];
      return low === undefined || high === undefined ? null : (low + high) / 2;
    },
  });
  db.aggregate("oh_last_value", {
    start: null,
    step: (_last: SqlValue, value: SqlValue) => value,
  });
};
