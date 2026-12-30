import type { Node } from "./ast-walk.ts";
import { children } from "./ast-walk.ts";
import type { Expr } from "./ast.ts";
import {
  dayOf,
  instantOfWall,
  isoMicros,
  MICROS,
  parseWall,
  wallAt,
} from "./compile/timezone.ts";
import { parse } from "./parser.ts";

const RELATIVE = /^-(?<count>\d+)(?<unit>[dh])$/u;

export interface QueryFilters {
  readonly dateRange?: { readonly date_from?: string | null } | null;
}

const timestamp: Expr = { kind: "field", chain: ["timestamp"] };

const HOUR = 3600n * MICROS.second;

const dateTime = (text: string): Expr => ({
  kind: "call",
  name: "toDateTime",
  args: [{ kind: "constant", value: text }],
  distinct: false,
});

const dayStart = (zone: string, wall: bigint): Expr => {
  const midnight = parseWall(`${dayOf(wall)}T00:00:00Z`) ?? wall;
  const first = wallAt(zone, instantOfWall(zone, midnight));
  return dateTime(isoMicros(first).slice(0, 19).replace("T", " "));
};

const within = (from: Expr, op: "<" | "<=", until: Expr): Expr => ({
  kind: "logical",
  op: "and",
  exprs: [
    { kind: "binary", op: ">=", left: timestamp, right: from },
    { kind: "binary", op, left: timestamp, right: until },
  ],
});

export const filtersPlaceholder = (
  filters: QueryFilters | null | undefined,
  { now, timezone }: { readonly now: string; readonly timezone: string },
): Expr => {
  const { count, unit } =
    RELATIVE.exec(filters?.dateRange?.date_from ?? "")?.groups ?? {};
  if (count === undefined) {
    return { kind: "constant", value: true };
  }
  const instant = parseWall(now) ?? 0n;
  if (unit === "h") {
    return within(
      dateTime(isoMicros(instant - BigInt(count) * HOUR)),
      "<=",
      dateTime(isoMicros(instant)),
    );
  }
  const today = wallAt(timezone, instant);
  return within(
    dayStart(timezone, today - BigInt(count) * MICROS.day),
    "<",
    dayStart(timezone, today + MICROS.day),
  );
};

export const hasFiltersPlaceholder = (text: string): boolean => {
  const stack: Node[] = [parse(text)];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (node.kind === "placeholder" && node.chain[0] === "filters") {
      return true;
    }
    stack.push(...children(node));
  }
  return false;
};
