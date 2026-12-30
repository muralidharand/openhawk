import { Option, Schema } from "effect";

import { TOP_EVENTS } from "../../event-counts/event-counts.ts";
import type { Span } from "../../shared/dashboard-ranges.ts";
import {
  bucketOf,
  DATE_FROM,
  dateFromOf,
} from "../../shared/dashboard-ranges.ts";
import { STATUSES } from "./issue-fields.ts";
import { PersonPropertyFilter } from "./person-filter-schema.ts";
import {
  BREAKDOWN_FITS,
  HogQLQuery,
  INTERVAL_FITS,
  TrendsQuery,
} from "./request-bodies.ts";

const optional = <Value extends Schema.Top>(value: Value) =>
  Schema.optionalKey(Schema.NullOr(value));

const Formatting = Schema.Struct({
  prefix: optional(Schema.String),
  suffix: optional(Schema.String),
  style: optional(Schema.Literals(["none", "number", "short", "percent"])),
  decimalPlaces: optional(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 20 })),
  ),
});
export type Formatting = typeof Formatting.Type;

const ChartAxis = Schema.Struct({
  column: Schema.String,
  settings: optional(
    Schema.Struct({
      formatting: optional(Formatting),
      display: optional(
        Schema.Struct({
          color: optional(Schema.String),
          label: optional(Schema.String),
          yAxisPosition: optional(Schema.Literals(["left", "right"])),
          displayType: optional(
            Schema.Literals(["auto", "line", "bar", "area"]),
          ),
        }),
      ),
    }),
  ),
});
export type ChartAxis = typeof ChartAxis.Type;

const YAxisSettings = Schema.Struct({
  label: optional(Schema.String),
  scale: optional(Schema.Literals(["linear", "logarithmic"])),
  startAtZero: optional(Schema.Boolean),
  showGridLines: optional(Schema.Boolean),
  showTicks: optional(Schema.Boolean),
});

const ChartSettings = Schema.Struct({
  xAxis: optional(ChartAxis),
  xAxisLabel: optional(Schema.String),
  yAxis: optional(Schema.Array(ChartAxis)),
  yAxisAtZero: optional(Schema.Boolean),
  leftYAxisSettings: optional(YAxisSettings),
  rightYAxisSettings: optional(YAxisSettings),
  goalLines: optional(
    Schema.Array(
      Schema.Struct({
        label: Schema.String,
        value: Schema.Finite,
        borderColor: optional(Schema.String),
        displayLabel: optional(Schema.Boolean),
      }),
    ),
  ),
  seriesBreakdownColumn: optional(Schema.String),
  showLegend: optional(Schema.Boolean),
  showXAxisTicks: optional(Schema.Boolean),
  showXAxisBorder: optional(Schema.Boolean),
  showYAxisBorder: optional(Schema.Boolean),
  showValuesOnSeries: optional(Schema.Boolean),
  showNullsAsZero: optional(Schema.Boolean),
  stackBars100: optional(Schema.Boolean),
});
export type ChartSettings = typeof ChartSettings.Type;

const DataVisualizationNode = Schema.Struct({
  kind: Schema.Literal("DataVisualizationNode"),
  source: HogQLQuery,
  display: optional(
    Schema.Literals([
      "ActionsTable",
      "BoldNumber",
      "ActionsLineGraph",
      "ActionsBar",
      "ActionsStackedBar",
    ]),
  ),
  chartSettings: optional(ChartSettings),
  tableSettings: optional(
    Schema.Struct({ columns: optional(Schema.Array(ChartAxis)) }),
  ),
});

const Count = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 10_000 }),
);

const ErrorTrackingQuery = Schema.Struct({
  kind: Schema.Literal("ErrorTrackingQuery"),
  orderBy: Schema.Literal("last_seen"),
  orderDirection: Schema.optionalKey(Schema.Literal("DESC")),
  dateRange: Schema.Struct({
    date_from: Schema.Literals(Object.values(DATE_FROM)),
  }),
  volumeResolution: Schema.Int,
  status: Schema.optionalKey(Schema.Literals([...STATUSES, "all"])),
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
  ),
  offset: Schema.optionalKey(Count),
});

const ActorsQuery = Schema.Struct({
  kind: Schema.Literal("ActorsQuery"),
  search: Schema.optionalKey(Schema.String),
  properties: Schema.optionalKey(Schema.Array(PersonPropertyFilter)),
  limit: Schema.optionalKey(Count),
  offset: Schema.optionalKey(Count),
});

const DataTableNode = Schema.Struct({
  kind: Schema.Literal("DataTableNode"),
  source: Schema.Union([ErrorTrackingQuery, ActorsQuery]),
  columns: optional(Schema.Array(Schema.String)),
});

const { modifiers, ...trendsFields } = TrendsQuery.fields;

const SavedTrends = Schema.Struct({
  ...trendsFields,
  modifiers: Schema.optionalKey(modifiers),
}).check(BREAKDOWN_FITS, INTERVAL_FITS);

const InsightVizNode = Schema.Struct({
  kind: Schema.Literal("InsightVizNode"),
  source: SavedTrends,
});

export type InsightQuery =
  | typeof DataVisualizationNode.Type
  | typeof InsightVizNode.Type
  | typeof DataTableNode.Type;

const decodeSql = Schema.decodeUnknownOption(DataVisualizationNode);
const decodeBuilt = Schema.decodeUnknownOption(
  Schema.Union([InsightVizNode, DataTableNode]),
  { onExcessProperty: "error" },
);

export const drawable = (query: unknown): Option.Option<InsightQuery> =>
  Option.orElse(decodeSql(query), () => decodeBuilt(query));

const SQL: ReadonlySet<unknown> = new Set(["HawkQLQuery", "HogQLQuery"]);
const CHARTS: ReadonlySet<unknown> = new Set([
  "FunnelsQuery",
  "LifecycleQuery",
  "PathsQuery",
  "PathsV2Query",
  "RetentionQuery",
  "StickinessQuery",
  "TrendsQuery",
  "WebStatsTableQuery",
]);

export const wrapped = (
  { kind }: Readonly<Record<string, unknown>>,
  text: string,
) => {
  if (SQL.has(kind)) {
    return `{"kind":"DataVisualizationNode","source":${text}}`;
  }
  return CHARTS.has(kind) ? `{"kind":"InsightVizNode","source":${text}}` : text;
};

type TrendsDisplay = (typeof TrendsQuery.Type)["trendsFilter"]["display"];

export const trendsInsight = (
  display: TrendsDisplay,
  span: Span,
  event: string | null = null,
) =>
  ({
    kind: "InsightVizNode",
    source: {
      kind: "TrendsQuery",
      series: [{ kind: "EventsNode", event }],
      dateRange: { date_from: dateFromOf(span) },
      interval: bucketOf(span),
      trendsFilter: { display },
      ...(display === "ActionsBarValue"
        ? {
            breakdownFilter: {
              breakdown: "event",
              breakdown_type: "event_metadata",
              breakdown_limit: TOP_EVENTS,
              breakdown_hide_other_aggregation: true,
            },
          }
        : {}),
    },
  }) as const satisfies InsightQuery;

export const OPEN_ERRORS: InsightQuery = {
  kind: "DataTableNode",
  source: {
    kind: "ErrorTrackingQuery",
    orderBy: "last_seen",
    dateRange: { date_from: "-7d" },
    volumeResolution: 0,
    status: "active",
    limit: 10,
  },
  columns: ["name -- Issue", "occurrences -- Events", "last_seen -- Last seen"],
};

export const DEFAULT_INSIGHTS: readonly {
  readonly name: string;
  readonly query: InsightQuery;
}[] = [
  { name: "Events per day", query: trendsInsight("ActionsLineGraph", 30) },
  { name: "Top events", query: trendsInsight("ActionsBarValue", 7) },
  { name: "Open errors", query: OPEN_ERRORS },
];
