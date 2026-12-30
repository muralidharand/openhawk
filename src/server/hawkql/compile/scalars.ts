import type { Expr } from "../ast.ts";
import { alignSent } from "./align-times.ts";
import { checkFloat } from "./compare.ts";
import {
  and,
  binary,
  call,
  cast,
  coalesce,
  constant,
  fail,
  isNull,
} from "./context.ts";
import { toFloat, toInt, wholePart } from "./conversions.ts";
import {
  startOf,
  startOfSundayWeek,
  toDate,
  toDateTime,
  toText,
  today,
} from "./dates.ts";
import { typeDefault } from "./fields.ts";
import type { Lowering } from "./lower-expr.ts";
import { personIdSides } from "./person-ids.ts";
import type { Spec } from "./spec.ts";
import {
  caseWhen,
  conditionOf,
  need,
  plainCall,
  text,
  zoneArg,
} from "./spec.ts";
import { typedConstants } from "./typed-constants.ts";
import type { Lowered, Ty } from "./types.ts";
import {
  booleanAsInteger,
  boolTy,
  isNumeric,
  lowered,
  NULL_TY,
  ty,
  unify,
} from "./types.ts";

const ifThen = (args: readonly Lowered[]): Lowered => {
  const [test, then, otherwise] = [need(args, 0), need(args, 1), need(args, 2)];
  const type = unify(then.ty, otherwise.ty);
  if (type === undefined) {
    return fail(
      "type_mismatch",
      "if() branches return different types; wrap them all in toString().",
    );
  }
  return lowered(
    {
      kind: "case",
      whens: [{ condition: conditionOf("if()", test), result: then.sql }],
      otherwise: otherwise.sql,
    },
    type,
    args,
  );
};

const multiIf = (args: readonly Lowered[]): Lowered => {
  if (args.length % 2 === 0) {
    return fail(
      "syntax_error",
      "multiIf() takes condition/result pairs and a default.",
    );
  }
  const otherwise = need(args, args.length - 1);
  let type: Ty | undefined = need(args, 1).ty;
  const whens: { condition: Expr; result: Expr }[] = [];
  for (let index = 0; index + 1 < args.length; index += 2) {
    const result = need(args, index + 1);
    type = type === undefined ? undefined : unify(type, result.ty);
    whens.push({
      condition: conditionOf("multiIf()", need(args, index)),
      result: result.sql,
    });
  }
  type = type === undefined ? undefined : unify(type, otherwise.ty);
  if (type === undefined) {
    return fail(
      "type_mismatch",
      "multiIf() branches return different types; wrap them all in toString().",
    );
  }
  return lowered({ kind: "case", whens, otherwise: otherwise.sql }, type, args);
};

const pick =
  (name: "greatest" | "least") =>
  (args: readonly Lowered[]): Lowered => {
    const values = args.map((arg) => booleanAsInteger(arg));
    let type: Ty | undefined = need(values, 0).ty;
    for (const value of values.slice(1)) {
      type = type === undefined ? undefined : unify(type, value.ty);
    }
    if (type === undefined || type.base === "unknown") {
      return fail(
        "type_mismatch",
        `${name}() arguments have different types; wrap them all in toString().`,
      );
    }
    const asFloat = type.base === "float";
    return lowered(
      call(
        name,
        ...values.map(({ sql }) => (asFloat ? cast(sql, "DOUBLE") : sql)),
      ),
      type,
      args,
    );
  };

const coalesceAll = (args: readonly Lowered[]): Lowered => {
  let type: Ty | undefined = need(args, 0).ty;
  for (const arg of args.slice(1)) {
    type = type === undefined ? undefined : unify(type, arg.ty);
  }
  if (type === undefined) {
    return fail(
      "type_mismatch",
      "coalesce() arguments have different types; wrap them all in toString().",
    );
  }
  const sure = args.findIndex((arg) => !arg.ty.nullable);
  const possible = sure === -1 ? args : args.slice(0, sure + 1);
  const wholeSeconds =
    type.base === "datetime" &&
    possible.every(
      (arg) => arg.ty.wholeSeconds === true || arg.ty.base === "null",
    );
  return lowered(
    coalesce(...args.map((arg) => arg.sql)),
    { ...type, nullable: sure === -1, wholeSeconds },
    args,
  );
};

type JsonReader = (getter: string) => Expr;

const jsonExtract =
  (base: Ty["base"], value: (read: JsonReader) => Expr) =>
  (args: readonly Lowered[]): Lowered => {
    const source = need(args, 0);
    const keys = args.slice(1);
    if (
      keys.some(
        (key) =>
          key.sql.kind !== "constant" || typeof key.sql.value !== "string",
      )
    ) {
      return fail(
        "unsupported_syntax",
        "JSONExtract paths must be text constants.",
      );
    }
    const read = value((getter) =>
      call(getter, source.sql, ...keys.map((key) => key.sql)),
    );
    return source.ty.nullable
      ? lowered(caseWhen(isNull(source.sql, true), read), ty(base, true), args)
      : lowered(read, ty(base), args);
  };

const jsonInteger = (read: JsonReader): Expr =>
  coalesce(read("json_int"), wholePart(read("json_float")), constant(0n));

const jsonBoolean = (read: JsonReader): Expr =>
  and(
    isNull(read("json_string")),
    coalesce(
      read("json_bool"),
      binary("!=", read("json_int"), constant(0n)),
      constant(false),
    ),
  );

const jsonHas = (args: readonly Lowered[]): Lowered => {
  const [source, ...keys] = args;
  if (source?.ty.base !== "string" && source?.ty.base !== "json") {
    return fail("type_mismatch", "JSONHas() takes JSON text.");
  }
  if (
    keys.some(
      ({ sql }) => sql.kind !== "constant" || typeof sql.value !== "string",
    )
  ) {
    return fail("unsupported_syntax", "JSONHas paths must be text constants.");
  }
  const has = call("json_has", source.sql, ...keys.map((key) => key.sql));
  return lowered(
    source.ty.nullable ? caseWhen(isNull(source.sql, true), has) : has,
    ty("boolean", source.ty.nullable),
    args,
  );
};

const TRUE_TEXT = "^(true|t|yes|y|on|enabled|enable|1)$";
const FALSE_TEXT = "^(false|f|no|n|off|disabled|disable|0)$";

const toBool = (args: readonly Lowered[]): Lowered => {
  const value = need(args, 0);
  if (value.ty.base === "boolean") {
    return { ...value, ty: boolTy(true) };
  }
  if (isNumeric(value.ty)) {
    return lowered(binary("!=", value.sql, constant(0n)), boolTy(true), args);
  }
  const spelled = (pattern: string): Expr =>
    call("regex_match", call("lower", text(args, 0).sql), constant(pattern));
  return lowered(
    {
      kind: "case",
      whens: [
        { condition: spelled(TRUE_TEXT), result: constant(true) },
        { condition: spelled(FALSE_TEXT), result: constant(false) },
      ],
    },
    boolTy(true),
    args,
  );
};

const assumeNotNull = (args: readonly Lowered[]): Lowered => {
  const value = need(args, 0);
  if (!value.ty.nullable) {
    return value;
  }
  const fallback = typeDefault(value.ty);
  return fallback === undefined
    ? fail("type_mismatch", "assumeNotNull() can't tell this value's type.")
    : lowered(
        coalesce(value.sql, fallback),
        { ...value.ty, nullable: false },
        args,
      );
};

const toStartOfWeek = (
  args: readonly Lowered[],
  lowering: Lowering,
): Lowered => {
  const value = need(args, 0);
  const { env } = lowering.state;
  const mode = args[1]?.sql ?? constant(BigInt(env.weekStart));
  if (
    mode.kind !== "constant" ||
    typeof mode.value !== "bigint" ||
    mode.value < 0n ||
    mode.value > 3n
  ) {
    return fail(
      "unsupported_syntax",
      "toStartOfWeek() takes 0 for weeks from Sunday or 1 for weeks from Monday.",
    );
  }
  return mode.value % 2n === 1n
    ? startOf(env, "week", value, { asDate: true })
    : startOfSundayWeek(env, value);
};

const now = (lowering: Lowering): Lowered =>
  lowered(cast(constant(lowering.state.env.now), "TIMESTAMP"), ty("datetime"));

const toTimeZone = (args: readonly Lowered[], lowering: Lowering): Lowered => {
  const value = need(args, 0);
  if (value.ty.base !== "datetime" && value.ty.base !== "null") {
    return fail("type_mismatch", "toTimeZone() takes a date-time.");
  }
  const zone = zoneArg(args, 1) ?? lowering.state.env.timezone;
  return {
    ...value,
    ty: { ...value.ty, base: "datetime", zone, showsOffset: true },
  };
};

const parseDateTimeBestEffort: Spec = {
  min: 1,
  max: 2,
  lower: (args, { state: { env } }) => {
    const value = need(args, 0);
    return value.ty.base === "string" || value.ty.base === "null"
      ? toDateTime(env, value, zoneArg(args, 1))
      : fail(
          "type_mismatch",
          "parseDateTimeBestEffort() takes text; use toDateTime() for other values.",
        );
  },
};

const startSpec = (unit: string, asDate: boolean, max: 1 | 2): Spec => ({
  min: 1,
  max,
  lower: (args, lowering) => {
    const zone = zoneArg(args, 1);
    return startOf(lowering.state.env, unit, need(args, 0), {
      asDate,
      ...(zone === undefined ? {} : { zone }),
    });
  },
});

export const SCALAR_SPECS: Readonly<Record<string, Spec>> = {
  toString: {
    min: 1,
    max: 1,
    lower: (args: readonly Lowered[], lowering: Lowering) =>
      toText(lowering.state.env, need(args, 0)),
  },
  toFloat: { min: 1, max: 1, lower: (args) => toFloat(need(args, 0)) },
  toInt: { min: 1, max: 1, lower: (args) => toInt(need(args, 0)) },
  toBool: { min: 1, max: 1, lower: toBool },
  toDate: {
    min: 1,
    max: 1,
    lower: (args, lowering) => toDate(lowering.state.env, need(args, 0)),
  },
  toDateTime: {
    min: 1,
    max: 2,
    lower: (args, lowering) =>
      toDateTime(lowering.state.env, need(args, 0), zoneArg(args, 1)),
  },
  parseDateTimeBestEffort,
  toTimeZone: { min: 1, max: 2, lower: toTimeZone },
  toStartOfHour: startSpec("hour", false, 1),
  toStartOfDay: startSpec("day", false, 2),
  toMonday: startSpec("week", true, 1),
  toStartOfWeek: { min: 1, max: 2, lower: toStartOfWeek },
  toStartOfMonth: startSpec("month", true, 1),
  toStartOfQuarter: startSpec("quarter", true, 1),
  toStartOfYear: startSpec("year", true, 1),
  now: { min: 0, max: 0, lower: (_args, lowering) => now(lowering) },
  today: {
    min: 0,
    max: 0,
    lower: (_args, lowering) => today(lowering.state.env),
  },
  if: { min: 3, max: 3, lower: ifThen },
  multiIf: { min: 3, max: 99, lower: multiIf },
  ifNull: { min: 2, max: 2, lower: coalesceAll },
  coalesce: { min: 1, max: 99, lower: coalesceAll },
  greatest: { min: 2, max: 99, lower: pick("greatest") },
  least: { min: 2, max: 99, lower: pick("least") },
  assumeNotNull: { min: 1, max: 1, lower: assumeNotNull },
  nullIf: {
    min: 2,
    max: 2,
    lower: (args, { state }) => {
      const given = personIdSides(state, need(args, 0), need(args, 1));
      const sides = typedConstants(...alignSent(state.env, ...given));
      checkFloat(...sides);
      return plainCall("nullif", ([value]) => ({
        ...(value?.ty ?? NULL_TY),
        nullable: true,
      }))(sides);
    },
  },
  isNull: {
    min: 1,
    max: 1,
    lower: (args) => lowered(isNull(need(args, 0).sql), ty("boolean"), args),
  },
  isNotNull: {
    min: 1,
    max: 1,
    lower: (args) =>
      lowered(isNull(need(args, 0).sql, true), ty("boolean"), args),
  },
  JSONHas: { min: 2, max: 6, lower: jsonHas },
  JSONExtractString: {
    min: 2,
    max: 6,
    lower: jsonExtract("string", (read) =>
      coalesce(read("json_text"), constant("")),
    ),
  },
  JSONExtractInt: {
    min: 2,
    max: 6,
    lower: jsonExtract("integer", jsonInteger),
  },
  JSONExtractFloat: {
    min: 2,
    max: 6,
    lower: jsonExtract("float", (read) =>
      coalesce(read("json_float"), constant(0)),
    ),
  },
  JSONExtractBool: {
    min: 2,
    max: 6,
    lower: jsonExtract("boolean", jsonBoolean),
  },
};
