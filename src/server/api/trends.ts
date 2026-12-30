import { Clock, Effect, Predicate } from "effect";

import { sqlString } from "../../cloud/lake/lake-sql.ts";
import { clockOf, keepsUtc } from "../../event-counts/clock.ts";
import type { Clock as CountsClock } from "../../event-counts/clock.ts";
import { EventCounts, TOP_EVENTS } from "../../event-counts/event-counts.ts";
import type {
  CountRequest,
  EventCountsBy,
} from "../../event-counts/event-counts.ts";
import type { Bucket } from "../../shared/dashboard-ranges.ts";
import { bucketStarts } from "../../shared/dashboard-ranges.ts";
import { dayOf, localTime, wallAt } from "../hawkql/compile/timezone.ts";
import { readEvents } from "../storage/basin-reader.ts";
import { incompleteEvents } from "./basin-events.ts";
import type { ProjectCaller } from "./envelope.ts";
import { literalTextProblem } from "./events-params.ts";
import { LAKE_ANSWERS } from "./lake-answers.ts";
import { boundedLakeRead, inQuerySlot, laneOf } from "./query-slots.ts";
import { momentOf, startOf } from "./relative-dates.ts";
import type { TrendsQuery } from "./request-bodies.ts";

const HOUR_SECONDS = 3600;
const DAY_MS = 24 * HOUR_SECONDS * 1000;

type CountsBy = EventCountsBy | Bucket;

const moved = (seconds: number) =>
  `"timestamp" ${seconds < 0 ? "-" : "+"} INTERVAL '${String(Math.abs(seconds))} seconds'`;

const localTimestamp = (clock: CountsClock) => {
  if (keepsUtc(clock)) {
    return "timestamp";
  }
  const [first, ...later] = clock.changes;
  if (first === undefined) {
    return moved(clock.seconds);
  }
  const steps = [first, ...later]
    .toReversed()
    .map(
      ({ at, seconds }) =>
        `WHEN timestamp >= CAST(${sqlString(at)} AS TIMESTAMP) THEN ${moved(seconds)}`,
    );
  return `CASE ${steps.join(" ")} ELSE ${moved(clock.seconds)} END`;
};

export const scopedCountQuery = (
  by: CountsBy,
  { since, until, event, clock }: CountRequest,
) => {
  const where = `FROM events WHERE timestamp >= CAST(${sqlString(since)} AS TIMESTAMP)${
    until === undefined
      ? ""
      : ` AND timestamp < CAST(${sqlString(until)} AS TIMESTAMP)`
  }${event === undefined ? "" : ` AND event = ${sqlString(event)}`}`;
  if (by === "event") {
    return `SELECT event AS key, count(*) AS n ${where} GROUP BY event ORDER BY n DESC, event LIMIT ${TOP_EVENTS}`;
  }
  if (by === "day") {
    return `SELECT CAST(CAST(${localTimestamp(clock)} AS DATE) AS VARCHAR) AS key, count(*) AS n ${where} GROUP BY 1 ORDER BY 1 LIMIT 10000`;
  }
  if (by === "hour" || by === "minute") {
    return `SELECT CAST(date_trunc('${by}', timestamp) AS VARCHAR) AS key, count(*) AS n ${where} GROUP BY 1 ORDER BY 1 LIMIT 10000`;
  }
  return `SELECT 'total' AS key, count(*) AS n ${where}`;
};

const scopedCounts = (by: CountsBy, params: CountRequest) =>
  Effect.gen(function* () {
    const { rows } = yield* readEvents(
      params.projectId,
      scopedCountQuery(by, params),
      {
        scope: "events",
        range: {
          lower: params.since,
          ...(params.until === undefined ? {} : { upper: params.until }),
        },
      },
    ).pipe(Effect.catchTags(LAKE_ANSWERS));
    if (rows.length >= 10_000 || (by === "total" && rows.length !== 1)) {
      return yield* incompleteEvents();
    }
    return yield* Effect.forEach(rows, (row) => {
      const raw = row["n"];
      const count =
        typeof raw === "string" && /^\d+$/u.test(raw) ? Number(raw) : raw;
      const key = row["key"];
      if (
        typeof key !== "string" ||
        typeof count !== "number" ||
        !Number.isSafeInteger(count) ||
        count < 0
      ) {
        return Effect.fail(incompleteEvents());
      }
      return Effect.succeed({ key, count });
    });
  });

type TrendsRequest = typeof TrendsQuery.Type;
type Display = TrendsRequest["trendsFilter"]["display"];
type Rows = readonly { readonly key: string; readonly count: number }[];

const BY_DISPLAY: Readonly<Record<Display, EventCountsBy>> = {
  ActionsLineGraph: "day",
  ActionsBarValue: "event",
  BoldNumber: "total",
};

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const dayLabel = (day: string) => {
  const date = new Date(day);
  return `${date.getUTCDate()}-${MONTHS[date.getUTCMonth()]}-${date.getUTCFullYear()}`;
};

const timeLabel = (time: string) => {
  const [day = "", clock] = time.split("T");
  return clock === undefined
    ? dayLabel(day)
    : `${dayLabel(day)} ${clock.slice(0, 5)}`;
};

const bucketOf = (key: string) =>
  key.length > "2026-12-28".length
    ? `${key.slice(0, "2026-12-28T13:00:00".length).replace(" ", "T")}Z`
    : key;

const microsOf = (at: number) => BigInt(at) * 1000n;

const onWholeHours = ({ seconds, changes }: CountsClock) =>
  [seconds, ...changes.map((change) => change.seconds)].every(
    (offset) => offset % HOUR_SECONDS === 0,
  );

const justAfter = (at: number) =>
  new Date(at).toISOString().replace("Z", "001Z");

const daysBetween = (zone: string, since: number, until: string) => {
  const first = Date.parse(dayOf(wallAt(zone, microsOf(since))));
  const last = Date.parse(until);
  return Array.from({ length: (last - first) / DAY_MS + 1 }, (_unused, at) =>
    new Date(first + at * DAY_MS).toISOString().slice(0, 10),
  );
};

const NO_NAME = { order: 0, custom_name: null } as const;

const total = (label: string, value: number) => ({
  data: [],
  days: [],
  count: 0,
  aggregated_value: value,
  label,
  ...NO_NAME,
});

const seriesOf = (
  by: CountsBy,
  rows: Rows,
  label: string,
  buckets: readonly string[],
  zone: string,
) => {
  if (by === "event") {
    return rows.map(({ key, count }) => ({
      ...total(key, count),
      breakdown_value: key,
    }));
  }
  if (by === "total") {
    return rows.map(({ count }) => total(label, count));
  }
  const counts = new Map(rows.map(({ key, count }) => [bucketOf(key), count]));
  const data = buckets.map((bucket) => counts.get(bucket) ?? 0);
  const days = buckets.map((bucket) => localTime(zone, bucket));
  return [
    {
      data,
      labels: days.map((day) => timeLabel(day)),
      days,
      count: data.reduce((sum, count) => sum + count, 0),
      label,
      ...NO_NAME,
    },
  ];
};

export const trendsAnswer = (
  {
    series: [{ event }],
    dateRange,
    interval,
    trendsFilter,
    modifiers,
  }: TrendsRequest,
  { caller, projectId, timezone }: ProjectCaller["Service"],
) =>
  Effect.gen(function* trendsRequest() {
    const unencodable = literalTextProblem("event", [event]);
    if (unencodable !== undefined) {
      return yield* unencodable;
    }
    const zone =
      modifiers?.convertToProjectTimezone === false ? "UTC" : timezone;
    const shown = BY_DISPLAY[trendsFilter.display];
    const by = shown === "day" ? interval : shown;
    const now = yield* Clock.currentTimeMillis;
    const reading = { now, timezone: zone };
    const rolling = dateRange.explicitDate === true || interval !== "day";
    const since = yield* (rolling ? momentOf : startOf)(
      "date_from",
      dateRange.date_from,
      interval === "day" ? reading : { now, timezone: "UTC" },
    );
    const start = Date.parse(since);
    const until = rolling
      ? justAfter(now)
      : yield* startOf("date_to", "-1d", { ...reading, forward: true });
    const clock = clockOf(zone, start, now);
    const params = {
      projectId,
      since,
      until,
      event: event ?? undefined,
      clock,
    };
    const hourly = yield* EventCounts;
    const counted =
      !rolling && by !== "hour" && by !== "minute" && onWholeHours(clock)
        ? yield* inQuerySlot(projectId, hourly.since(by, params))
        : undefined;
    if (Predicate.isTagged(counted, "ProjectUnavailable")) {
      return yield* incompleteEvents();
    }
    const rows = Predicate.isTagged(counted, "Counted")
      ? counted.rows
      : yield* boundedLakeRead(
          projectId,
          laneOf(caller),
          scopedCounts(by, params),
        );
    const today = dayOf(wallAt(zone, microsOf(now)));
    return {
      results: seriesOf(
        by,
        rows,
        event ?? "All events",
        interval === "day"
          ? daysBetween(zone, start, today)
          : bucketStarts(start, now, interval),
        zone,
      ),
      resolved_date_range: {
        date_from: localTime(zone, since),
        date_to: localTime(
          zone,
          new Date(rolling ? now : Date.parse(until) - 1).toISOString(),
        ),
      },
    };
  });
