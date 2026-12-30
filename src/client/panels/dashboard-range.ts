import type { Dashboard, PanelQuery, Tile } from "@/client/api/dashboards";
import { panelQueryOf } from "@/client/api/dashboards";

import type { Range } from "../../shared/dashboard-ranges.ts";
import {
  bucketOf,
  DATE_FROM,
  DEFAULT_RANGE,
  isHours,
  RANGES,
} from "../../shared/dashboard-ranges.ts";
import { usesFilters } from "./filters-placeholder.ts";
import { sqlIn, templateOf } from "./templates.ts";

export const savedRange = ({ filters }: Pick<Dashboard, "filters">) =>
  RANGES.find((range) => filters["date_from"] === DATE_FROM[range]) ??
  DEFAULT_RANGE;

export const rangedPanel = (
  saved: PanelQuery,
  range: Range,
): PanelQuery | undefined => {
  const date_from = DATE_FROM[range];
  if (saved.kind === "DataTableNode") {
    const { source } = saved;
    return source.kind === "ErrorTrackingQuery"
      ? {
          ...saved,
          source: { ...source, dateRange: { ...source.dateRange, date_from } },
        }
      : undefined;
  }
  if (saved.kind === "InsightVizNode") {
    const { source } = saved;
    return {
      ...saved,
      source: {
        ...source,
        dateRange: { ...source.dateRange, date_from },
        interval: bucketOf(range),
      },
    };
  }
  const { source } = saved;
  const query =
    isHours(range) || templateOf(saved)?.kind === "recordings-per-day"
      ? sqlIn(source.query, range)
      : undefined;
  if (usesFilters(source.query)) {
    return {
      ...saved,
      source: {
        ...source,
        query: query ?? source.query,
        filters: { ...source.filters, dateRange: { date_from } },
      },
    };
  }
  return query === undefined
    ? undefined
    : { ...saved, source: { ...source, query } };
};

export const tileQuery = (tile: Tile, range: Range) => {
  const saved = panelQueryOf(tile.insight.query);
  const shown =
    saved === undefined ? undefined : (rangedPanel(saved, range) ?? saved);
  return { saved, shown };
};
