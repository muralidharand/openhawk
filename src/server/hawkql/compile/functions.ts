import { children } from "../ast-walk.ts";
import type { Node } from "../ast-walk.ts";
import type {
  Call,
  Expr,
  Select,
  WindowFrameBound,
  WindowSpec,
} from "../ast.ts";
import { AGGREGATE_SPECS, numberOrNaN } from "./aggregates.ts";
import { lowerArrayJoin } from "./array-join.ts";
import { ARRAY_SPECS, notArrays } from "./arrays.ts";
import { withoutNaN } from "./compare.ts";
import type { CompileEnv } from "./context.ts";
import { call, cast, fail } from "./context.ts";
import { DATE_DIFF_SPECS } from "./date-diff.ts";
import { DATE_FUNCTION_SPECS } from "./date-functions.ts";
import { guardedWindow } from "./guards.ts";
import { noInSubquery } from "./in-subquery.ts";
import { INTERVAL_SPECS } from "./intervals.ts";
import type { Lowering } from "./lower-expr.ts";
import { QUANTILE_SPECS } from "./quantiles.ts";
import { ROUNDING_SPECS } from "./rounding.ts";
import { lowerRowOffset, ROW_OFFSETS } from "./row-offsets.ts";
import { SCALAR_SPECS } from "./scalars.ts";
import { sourceOrder } from "./sorted.ts";
import type { Recur, Spec } from "./spec.ts";
import { text } from "./spec.ts";
import { firstStored } from "./stored-text.ts";
import { TEXT_SPECS } from "./text-functions.ts";
import { TEXT_SLICE_SPECS } from "./text-slices.ts";
import type { Lowered } from "./types.ts";
import { lowered, ty } from "./types.ts";
import { URL_SPECS } from "./urls.ts";

const SPECS: ReadonlyMap<string, Spec> = new Map([
  ...Object.entries(AGGREGATE_SPECS),
  ...Object.entries(ARRAY_SPECS),
  ...Object.entries(SCALAR_SPECS),
  ...Object.entries(TEXT_SPECS),
  ...Object.entries(TEXT_SLICE_SPECS),
  ...Object.entries(URL_SPECS),
  ...Object.entries(INTERVAL_SPECS),
  ...Object.entries(DATE_DIFF_SPECS),
  ...Object.entries(DATE_FUNCTION_SPECS),
  ...Object.entries(ROUNDING_SPECS),
  ...Object.entries(QUANTILE_SPECS),
]);

const TAKES_ARRAYS: ReadonlySet<string> = new Set([
  ...Object.keys(ARRAY_SPECS),
  "length",
  "empty",
  "notEmpty",
  "if",
  "multiIf",
]);

const ALIASES: ReadonlyMap<string, string> = new Map([
  ["toInt64", "toInt"],
  ["toInt64OrNull", "toInt"],
  ["toIntOrNull", "toInt"],
  ["toFloat64", "toFloat"],
  ["toFloat64OrNull", "toFloat"],
  ["toFloatOrNull", "toFloat"],
  ["parseDateTimeBestEffortOrNull", "parseDateTimeBestEffort"],
  ["toStartOfFiveMinute", "toStartOfFiveMinutes"],
  ["toTimezone", "toTimeZone"],
  ["date_trunc", "dateTrunc"],
  ["date_diff", "dateDiff"],
]);

const CASE_INSENSITIVE: ReadonlySet<string> = new Set([
  "count",
  "sum",
  "avg",
  "min",
  "max",
  "coalesce",
  "lower",
  "upper",
  "concat",
  "abs",
  "if",
  "nullif",
  "length",
  "round",
  "floor",
  "ceil",
  "greatest",
  "least",
  "substring",
  "position",
]);

const WINDOW_ONLY: ReadonlySet<string> = new Set([
  "row_number",
  "rank",
  "dense_rank",
]);
const WINDOW_AGGREGATES: ReadonlySet<string> = new Set([
  "count",
  "sum",
  "avg",
  "min",
  "max",
]);

const lookup = (called: string): [string, Spec] | undefined => {
  const name = ALIASES.get(called) ?? called;
  const exact = SPECS.get(name);
  if (exact !== undefined) {
    return [name, exact];
  }
  const lower = name.toLowerCase();
  const folded = [...SPECS.keys()].find(
    (key) => key.toLowerCase() === lower && CASE_INSENSITIVE.has(lower),
  );
  const spec = folded === undefined ? undefined : SPECS.get(folded);
  return folded === undefined || spec === undefined
    ? undefined
    : [folded, spec];
};

const bound = (recur: Recur, value: WindowFrameBound): WindowFrameBound => {
  if (value.offset === undefined) {
    return value;
  }
  const offset = recur(value.offset);
  if (offset.sql.kind !== "constant" || typeof offset.sql.value !== "bigint") {
    return fail(
      "unsupported_syntax",
      "Window frame offsets must be whole numbers.",
    );
  }
  return { kind: value.kind, offset: offset.sql };
};

export const groupsRows = (
  select: Select,
  params: CompileEnv["params"],
): boolean => {
  const stack: Node[] = [
    ...select.columns,
    ...select.orderBy.map((item) => item.expr),
    ...(select.limitBy?.keys ?? []),
  ];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (node.kind === "select" || node.kind === "unionAll") {
      continue;
    }
    if (
      node.kind === "call" &&
      node.over === undefined &&
      lookup(node.name)?.[1].aggregate === true
    ) {
      return true;
    }
    const given: Expr | undefined =
      node.kind === "placeholder"
        ? params?.get(node.chain.join("."))
        : undefined;
    stack.push(...children(node), ...(given === undefined ? [] : [given]));
  }
  return select.groupBy !== undefined || select.having !== undefined;
};

const windowOf = (
  { state, scope }: Lowering,
  read: Recur,
  spec: WindowSpec,
  numbered = false,
): WindowSpec => {
  const recur: Recur = (expr) => noInSubquery(read(expr), "OVER");
  const inherits =
    (numbered || spec.frame?.unit === "rows") &&
    !scope.aggregateLevel &&
    spec.orderBy.every(({ expr }) => expr.kind === "constant");
  const inherited = inherits ? sourceOrder(state, scope) : [];
  const partitionBy = spec.partitionBy.map((expr) => recur(expr).sql);
  const orderBy =
    inherited.length > 0
      ? inherited
      : spec.orderBy.map((item) => ({
          ...item,
          expr: withoutNaN(recur(item.expr)),
          nulls: item.nulls ?? "last",
        }));
  return {
    ...guardedWindow(state, scope, { partitionBy, orderBy }),
    ...(spec.frame === undefined
      ? {}
      : {
          frame: {
            unit: spec.frame.unit,
            start: bound(recur, spec.frame.start),
            ...(spec.frame.end === undefined
              ? {}
              : { end: bound(recur, spec.frame.end) }),
          },
        }),
  };
};

const hexDigest = (
  { name, args: [hashed] }: Call,
  recur: Recur,
): Lowered | undefined => {
  if (
    name !== "hex" ||
    hashed?.kind !== "call" ||
    hashed.name !== "MD5" ||
    hashed.args.length !== 1
  ) {
    return undefined;
  }
  const args = hashed.args.map((arg) => recur(arg));
  const value = text(args, 0);
  return lowered(
    call("upper", call("md5", value.sql)),
    ty("string", value.ty.nullable),
    args,
  );
};

const lowerNamed = (lowering: Lowering, node: Call, recur: Recur): Lowered => {
  const found = lookup(node.name);
  if (node.params !== undefined && found?.[1].params !== true) {
    return fail(
      "unsupported_syntax",
      `${node.name}(…)(…) parametric calls aren't supported.`,
      node.position,
    );
  }
  if (node.over !== undefined && WINDOW_ONLY.has(node.name)) {
    if (node.args.length > 0) {
      return fail(
        "syntax_error",
        `${node.name}() takes no arguments.`,
        node.position,
      );
    }
    return {
      ...lowered(
        cast(
          {
            kind: "call",
            name: node.name,
            args: [],
            distinct: false,
            over: windowOf(
              lowering,
              recur,
              node.over,
              node.name === "row_number",
            ),
          },
          "BIGINT",
        ),
        ty("integer"),
      ),
      window: true,
    };
  }
  if (node.name === "arrayJoin" && node.over === undefined) {
    return lowerArrayJoin(lowering, node, recur);
  }
  const offset = ROW_OFFSETS.get(node.name);
  if (offset !== undefined) {
    return lowerRowOffset(
      node,
      offset,
      node.args.map((arg) =>
        noInSubquery(notArrays(`${node.name}()`, recur)(arg), `${node.name}()`),
      ),
      node.over === undefined
        ? undefined
        : windowOf(lowering, recur, node.over, true),
    );
  }
  if (found === undefined) {
    return fail(
      "unknown_function",
      `Unknown function ${node.name}().`,
      node.position,
    );
  }
  const [name, spec] = found;
  if (node.args.length < spec.min || node.args.length > spec.max) {
    return fail(
      "wrong_arity",
      `${name}() takes ${spec.min === spec.max ? spec.min : `${spec.min} to ${spec.max}`} arguments.`,
      node.position,
    );
  }
  if (node.distinct && name !== "count") {
    return fail(
      "unsupported_syntax",
      `DISTINCT is only supported in count().`,
      node.position,
    );
  }
  if (node.distinct && node.over !== undefined) {
    return fail(
      "unsupported_syntax",
      `count(DISTINCT …) can't be used with OVER.`,
      node.position,
    );
  }
  const starred = node.args.length === 1 && node.args[0]?.kind === "star";
  if (starred && name !== "count") {
    return fail("syntax_error", `${name}(*) isn't valid.`, node.position);
  }
  const plain = TAKES_ARRAYS.has(name) ? recur : notArrays(`${name}()`, recur);
  const read: Recur =
    spec.aggregate === true || node.over !== undefined
      ? (expr) => noInSubquery(plain(expr), `${name}()`)
      : plain;
  const given = name.startsWith("JSON") ? firstStored(node.args) : node.args;
  const args = starred ? [] : given.map((arg) => read(arg));
  if (
    spec.aggregate === true &&
    args.some((arg) => arg.aggregate && !arg.window)
  ) {
    return fail(
      "syntax_error",
      `Aggregate functions can't be nested inside ${name}().`,
      node.position,
    );
  }
  if (
    node.over !== undefined &&
    args.some((arg) => arg.ty.base === "boolean")
  ) {
    return fail(
      "unsupported_syntax",
      `${name}() over booleans can't be used with OVER.`,
      node.position,
    );
  }
  const result = spec.lower(args, lowering, node);
  if (node.over === undefined) {
    return result;
  }
  if (!WINDOW_AGGREGATES.has(name)) {
    return fail(
      "unsupported_syntax",
      `${name}() can't be used with OVER.`,
      node.position,
    );
  }
  const over = windowOf(lowering, recur, node.over);
  const windowed =
    (total: string) =>
    (...inputs: readonly Expr[]): Expr => ({
      kind: "call",
      name: total,
      args: inputs,
      distinct: false,
      over,
    });
  const [value] = args;
  return {
    ...lowered(
      value !== undefined && (name === "min" || name === "max")
        ? numberOrNaN(value, windowed(name), windowed("max"))
        : windowed(name)(
            ...(starred
              ? [{ kind: "star" } as const]
              : args.map(({ sql }) => sql)),
          ),
      {
        ...result.ty,
        nullable: name !== "count",
        ...(name === "sum" && !result.ty.nullable
          ? { whenEmpty: "default" }
          : {}),
      },
      args,
    ),
    aggregate: args.some((arg) => arg.aggregate),
    window: true,
  };
};

export const lowerCall = (
  lowering: Lowering,
  node: Call,
  recur: Recur,
): Lowered => hexDigest(node, recur) ?? lowerNamed(lowering, node, recur);
