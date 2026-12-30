import { Schema } from "effect";

import type { HourSpan } from "../../shared/dashboard-ranges.ts";
import { optionalParam } from "./search-params.ts";

const DAY_MS = 86_400_000;
const EARLIEST = "0001-01-01T00:00:00Z";

const DAYS = [1, 7, 30, 90] as const;
export const EVENT_RANGES = [...DAYS, "all"] as const;
export type EventRange = (typeof EVENT_RANGES)[number];

export const DEFAULT_ISSUE_RANGE: EventRange = 7;

export const eventRangeParam = optionalParam(
  Schema.Union([
    Schema.Literal("all"),
    Schema.Union([Schema.Finite, Schema.FiniteFromString]).pipe(
      Schema.decodeTo(Schema.Literals(DAYS)),
    ),
  ]),
);

const longerThan = (range: EventRange) =>
  EVENT_RANGES.slice(EVENT_RANGES.indexOf(range) + 1);

export const nextRange = (range: EventRange): EventRange | undefined =>
  longerThan(range)[0];

export const rangeStart = (range: EventRange, now: number) =>
  range === "all" ? EARLIEST : new Date(now - range * DAY_MS).toISOString();

const firstWith = (
  ranges: readonly EventRange[],
  time: string,
  now: number,
): EventRange | undefined =>
  ranges.find(
    (range) => Date.parse(rangeStart(range, now)) <= Date.parse(time),
  );

export const longerRangeWith = (
  range: EventRange,
  time: string,
  now: number = Date.now(),
): EventRange | undefined => firstWith(longerThan(range), time, now);

export const shortestRangeWith = (
  time: string,
  now: number = Date.now(),
): EventRange => firstWith(EVENT_RANGES, time, now) ?? "all";

export const issuesSince = (range: EventRange): string => {
  if (range === "all") {
    return EARLIEST;
  }
  return range === 1 ? "-24h" : `-${String(range)}d`;
};

export const issueEventsAfter = (range: EventRange): string =>
  range === "all" ? EARLIEST : `${issuesSince(range)}Start`;

export const rangeText = (range: EventRange | HourSpan) => {
  if (range === "all") {
    return "all time";
  }
  if (range === "1h") {
    return "the last hour";
  }
  return range === 1 || range === "24h"
    ? "the last 24 hours"
    : `the last ${String(range)} days`;
};
