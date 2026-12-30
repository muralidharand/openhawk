import type { PanelQuery } from "@/client/api/dashboards";
import type { IssueStatus } from "@/client/api/issues";
import { sqlLiteral } from "@/client/api/sql";
import type { EventRange } from "@/client/lib/event-range";
import { EVENT_RANGES } from "@/client/lib/event-range";
import { TOP_EVENTS } from "@/event-counts/event-counts";
import type { PersonPropertyFilter } from "@/server/api/person-filter-schema";

import { hourSpanOf } from "../../shared/dashboard-ranges.ts";
import { fillFilters } from "./filters-placeholder.ts";
import { BUCKET_START, templateOf } from "./templates.ts";

export type Drill =
  | {
      readonly to: "/project/$projectId/errors";
      readonly status: IssueStatus | "all";
      readonly range?: EventRange;
    }
  | { readonly to: "/project/$projectId/recordings" }
  | { readonly to: "/project/$projectId/people"; readonly q?: string }
  | { readonly to: "/project/$projectId/sql"; readonly q: string };

const BY_KIND: Readonly<Record<string, Drill>> = {
  "recordings-per-day": { to: "/project/$projectId/recordings" },
  "unique-users": { to: "/project/$projectId/people" },
};

type TrendsSource = Extract<
  PanelQuery,
  { readonly kind: "InsightVizNode" }
>["source"];

const inLast = (dateFrom: string): string =>
  dateFrom.endsWith("h")
    ? `timestamp >= now() - interval ${dateFrom.slice(1, -1)} hour and timestamp <= now()`
    : `timestamp >= today() - interval ${dateFrom.slice(1, -1)} day and timestamp < today() + interval 1 day`;

const trendsSql = ({
  series,
  dateRange,
  interval,
  trendsFilter,
}: TrendsSource) => {
  const [{ event }] = series;
  const rows = `from events
where ${inLast(dateRange.date_from)}${event === null ? "" : `\n  and event = ${sqlLiteral(event)}`}`;
  if (trendsFilter.display === "ActionsLineGraph") {
    return `select ${BUCKET_START[interval]} as ${interval}, count() as events
${rows}
group by ${interval}
order by ${interval}`;
  }
  return trendsFilter.display === "BoldNumber"
    ? `select count() as total\n${rows}`
    : `select event, count() as events
${rows}
group by event
order by events desc
limit ${TOP_EVENTS}`;
};

type SqlSource = Extract<
  PanelQuery,
  { readonly kind: "DataVisualizationNode" }
>["source"];

const needsMoreThanText = ({ values, limit, offset }: SqlSource) =>
  Object.keys(values ?? {}).length > 0 ||
  typeof limit === "number" ||
  (offset ?? 0) > 0;

const sourceSql = ({ query, filters }: SqlSource) => {
  const from = filters?.dateRange?.date_from ?? "all";
  return from === "all" ? query : fillFilters(query, `(${inLast(from)})`);
};

type ListSource = Extract<
  PanelQuery,
  { readonly kind: "DataTableNode" }
>["source"];

const POSITIVE = new Set<unknown>([undefined, null, "exact", "icontains"]);

const emailOf = ({ key, operator, value }: PersonPropertyFilter) =>
  key === "email" && POSITIVE.has(operator) && typeof value === "string"
    ? value
    : undefined;

const rangeOf = (dateFrom: string | null | undefined) => {
  const range = EVENT_RANGES.find((days) => dateFrom === `-${days}d`);
  return range === undefined ? {} : { range };
};

const listDrill = (source: ListSource): Drill | undefined => {
  if (source.kind === "ErrorTrackingQuery") {
    if (hourSpanOf(source.dateRange.date_from) !== undefined) {
      return undefined;
    }
    return {
      to: "/project/$projectId/errors",
      status: source.status ?? "all",
      ...rangeOf(source.dateRange.date_from),
    };
  }
  const { search, properties = [] } = source;
  const terms = [
    ...(search === undefined ? [] : [search]),
    ...properties.map((filter) => emailOf(filter)),
  ];
  const [q] = terms;
  if (terms.length === 0) {
    return { to: "/project/$projectId/people" };
  }
  return terms.length > 1 || q === undefined
    ? undefined
    : { to: "/project/$projectId/people", q };
};

const isRolling = ({ dateRange, modifiers }: TrendsSource) =>
  dateRange.explicitDate === true ||
  modifiers?.convertToProjectTimezone === false;

export const drillOf = (query: PanelQuery): Drill | undefined => {
  if (query.kind === "DataTableNode") {
    return listDrill(query.source);
  }
  if (
    query.kind === "InsightVizNode"
      ? isRolling(query.source)
      : needsMoreThanText(query.source)
  ) {
    return undefined;
  }
  const q =
    query.kind === "InsightVizNode"
      ? trendsSql(query.source)
      : sourceSql(query.source);
  return (
    BY_KIND[templateOf(query)?.kind ?? ""] ?? {
      to: "/project/$projectId/sql",
      q,
    }
  );
};
