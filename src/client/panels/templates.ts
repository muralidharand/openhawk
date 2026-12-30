import { Equal } from "effect";

import type { PanelQuery } from "@/client/api/dashboards";

import { TOP_EVENTS } from "../../event-counts/event-counts.ts";
import { OPEN_ERRORS, trendsInsight } from "../../server/api/insight-query.ts";
import type { Bucket, Span } from "../../shared/dashboard-ranges.ts";
import {
  bucketOf,
  bucketsIn,
  dateFromOf,
  hourSpanOf,
  isHours,
} from "../../shared/dashboard-ranges.ts";
import {
  recordingsIn,
  recordingWindow,
} from "../../shared/recordings-by-day.ts";

export interface PanelOptions {
  readonly event?: string;
  readonly days?: Span | undefined;
}

export interface Example {
  readonly shape: "line" | "bars" | "list" | "number";
  readonly values: readonly number[];
}

export interface PanelTemplate {
  readonly kind: string;
  readonly name: string;
  readonly example: Example;
  readonly options: readonly (keyof PanelOptions)[];
  readonly needsEvent: boolean;
  readonly title: (options: PanelOptions) => string;
  readonly build: (options: PanelOptions) => PanelQuery;
}

const DEFAULT_DAYS = 30;
const DAY_MS = 86_400_000;

const spanOf = ({ days = DEFAULT_DAYS }: PanelOptions): Span =>
  isHours(days) ? days : Math.min(Math.max(Math.trunc(days), 1), 365);

export const BUCKET_START: Readonly<Record<Bucket, string>> = {
  day: "toDate(timestamp)",
  hour: "toStartOfHour(toTimeZone(timestamp, 'UTC'))",
  minute: "toStartOfMinute(toTimeZone(timestamp, 'UTC'))",
};

const eventOf = ({ event = "" }: PanelOptions): string | null =>
  event === "" ? null : event;

const ROWS_OF = "{filters}";

const sqlChart = (
  options: PanelOptions,
  text: string,
  display: "ActionsLineGraph" | "ActionsBar",
  [x, y, label]: readonly [string, string, string],
): PanelQuery => ({
  kind: "DataVisualizationNode",
  source: {
    kind: "HogQLQuery",
    query: text,
    ...(text.includes(ROWS_OF)
      ? { filters: { dateRange: { date_from: dateFromOf(spanOf(options)) } } }
      : {}),
  },
  display,
  chartSettings: {
    xAxis: { column: x },
    yAxis: [{ column: y, settings: { display: { label } } }],
  },
});

const usersIn = (bucket: Bucket) =>
  `select ${BUCKET_START[bucket]} as day, count(distinct person_id) as value
from events
where ${ROWS_OF}
group by day
order by day`;

const topPageviews = (options: PanelOptions, property: string) =>
  sqlChart(
    options,
    `select ${property} as label, count() as value
from events
where ${ROWS_OF}
  and event = '$pageview'
  and ${property} is not null
group by label
order by value desc
limit ${TOP_EVENTS}`,
    "ActionsBar",
    ["label", "value", "Page views"],
  );

export const TEMPLATES: readonly PanelTemplate[] = [
  {
    kind: "events-per-day",
    name: "Events per day",
    example: { shape: "line", values: [30, 45, 38, 62, 55, 80, 72] },
    options: ["event", "days"],
    needsEvent: false,
    title: (options) =>
      options.event === undefined || options.event === ""
        ? "Events per day"
        : `${options.event} per day`,
    build: (options) =>
      trendsInsight("ActionsLineGraph", spanOf(options), eventOf(options)),
  },
  {
    kind: "top-events",
    name: "Top events",
    example: { shape: "bars", values: [95, 62, 38, 20] },
    options: ["days"],
    needsEvent: false,
    title: () => "Top events",
    build: (options) => trendsInsight("ActionsBarValue", spanOf(options)),
  },
  {
    kind: "unique-users",
    name: "Unique users",
    example: { shape: "line", values: [22, 28, 40, 44, 58, 63, 84] },
    options: ["days"],
    needsEvent: false,
    title: () => "Unique users",
    build: (options) =>
      sqlChart(
        options,
        usersIn(bucketOf(spanOf(options))),
        "ActionsLineGraph",
        ["day", "value", "People"],
      ),
  },
  {
    kind: "open-errors",
    name: "Open errors",
    example: { shape: "list", values: [70, 48, 60] },
    options: [],
    needsEvent: false,
    title: () => "Open errors",
    build: () => OPEN_ERRORS,
  },
  {
    kind: "recordings-per-day",
    name: "Recordings per day",
    example: { shape: "line", values: [60, 35, 70, 42, 78, 50, 66] },
    options: ["days"],
    needsEvent: false,
    title: () => "Recordings per day",
    build: (options) =>
      sqlChart(options, recordingsIn(spanOf(options)), "ActionsLineGraph", [
        "day",
        "value",
        "Recordings",
      ]),
  },
  {
    kind: "event-count",
    name: "Count of one event",
    example: { shape: "number", values: [] },
    options: ["event", "days"],
    needsEvent: true,
    title: (options) => options.event ?? "Events",
    build: (options) =>
      trendsInsight("BoldNumber", spanOf(options), eventOf(options)),
  },
  {
    kind: "top-pages",
    name: "Top pages",
    example: { shape: "bars", values: [88, 74, 52, 40] },
    options: ["days"],
    needsEvent: false,
    title: () => "Top pages",
    build: (options) => topPageviews(options, "properties.$pathname"),
  },
  {
    kind: "browsers",
    name: "Browsers",
    example: { shape: "bars", values: [90, 34, 22, 10] },
    options: ["days"],
    needsEvent: false,
    title: () => "Browsers",
    build: (options) => topPageviews(options, "properties.$browser"),
  },
];

export const defaultOptions = (template: PanelTemplate): PanelOptions => ({
  ...(template.options.includes("days") ? { days: DEFAULT_DAYS } : {}),
  ...(template.needsEvent ? { event: "$pageview" } : {}),
});

const DAYS = /^-(?<days>\d+)d$/u;

const spanIn = (dateFrom: string | null | undefined): Span | undefined => {
  const hours = hourSpanOf(dateFrom);
  if (hours !== undefined) {
    return hours;
  }
  const days = DAYS.exec(dateFrom ?? "")?.groups?.["days"];
  return days === undefined ? undefined : Number(days);
};

const optionsIn = (query: PanelQuery): PanelOptions => {
  if (query.kind === "DataTableNode") {
    return {};
  }
  if (query.kind === "InsightVizNode") {
    const [{ event }] = query.source.series;
    return {
      days: spanIn(query.source.dateRange.date_from),
      ...(event === null ? {} : { event }),
    };
  }
  return {
    days:
      spanIn(query.source.filters?.dateRange?.date_from) ??
      recordingWindow(query.source.query),
  };
};

export const templateOf = (query: PanelQuery): PanelTemplate | undefined => {
  const options = optionsIn(query);
  return TEMPLATES.find(({ build }) => Equal.equals(build(options), query));
};

const USERS = new Set(
  (["day", "hour", "minute"] as const).map((bucket) => usersIn(bucket)),
);

export const sqlIn = (text: string, span: Span): string | undefined => {
  if (USERS.has(text)) {
    return usersIn(bucketOf(span));
  }
  return recordingWindow(text) === undefined ? undefined : recordingsIn(span);
};

export const bucketIn = (query: PanelQuery): Bucket =>
  query.kind === "InsightVizNode"
    ? query.source.interval
    : bucketOf(spanOf(optionsIn(query)));

export const titleIn = (title: string, query: PanelQuery): string => {
  const custom =
    query.kind === "DataVisualizationNode" &&
    sqlIn(query.source.query, DEFAULT_DAYS) === undefined;
  return custom
    ? title
    : title.replace(/ per day$/u, ` per ${bucketIn(query)}`);
};

const DAILY_SQL = new Set(["unique-users", "recordings-per-day"]);

type Rows = readonly Readonly<Record<string, unknown>>[];

const spanToFill = (query: PanelQuery, rows: Rows): Span | undefined =>
  rows.length > 0 && DAILY_SQL.has(templateOf(query)?.kind ?? "")
    ? spanOf(optionsIn(query))
    : undefined;

const filled = (rows: Rows, starts: readonly string[]): Rows => {
  const counted = new Map(rows.map((row) => [row["day"], row]));
  return starts.map((day) => counted.get(day) ?? { day, value: 0 });
};

export const everyDay = (
  query: PanelQuery,
  rows: Rows,
  today: string,
): Rows => {
  const days = spanToFill(query, rows);
  if (days === undefined || isHours(days)) {
    return rows;
  }
  const last = Date.parse(today);
  return filled(
    rows,
    Array.from({ length: days + 1 }, (_unused, index) =>
      new Date(last - (days - index) * DAY_MS).toISOString().slice(0, 10),
    ),
  );
};

export const everyTime = (
  query: PanelQuery,
  rows: Rows,
  now: string | undefined,
) => {
  const span = spanToFill(query, rows);
  if (now === undefined || span === undefined || !isHours(span)) {
    return { rows };
  }
  const starts = bucketsIn(span, Date.parse(now));
  return { rows: filled(rows, starts), latest: starts.at(-1) };
};
