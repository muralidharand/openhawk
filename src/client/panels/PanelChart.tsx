import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChartBarIcon,
} from "@phosphor-icons/react";
import type { ReactNode } from "react";

import type { PanelQuery } from "@/client/api/dashboards";
import { cellText } from "@/client/components/table/DataTable";
import { RowTitle } from "@/client/components/table/RowTitle";
import { eventNameOf } from "@/client/lib/describe-event";
import type {
  ChartAxis,
  ChartSettings,
  Formatting,
} from "@/server/api/insight-query";

import { compactNumber, formatNumber, scaled } from "./format.ts";
import { numberTrend } from "./number-trend.ts";
import type { PanelColumn } from "./PanelTable.tsx";
import { PanelTable } from "./PanelTable.tsx";
import type { PanelState } from "./run-panel.ts";
import { SeriesChart } from "./SeriesChart.tsx";
import { TileMessage } from "./TileMessage.tsx";

type Rows = PanelState["rows"];

const metricText = (value: unknown, formatting?: Formatting | null) =>
  typeof value === "number"
    ? formatNumber(scaled(value, formatting), formatting, navigator.languages)
    : cellText(value);

const Metric = ({
  text,
  children,
}: {
  readonly text: string;
  readonly children: ReactNode;
}) => (
  <div className="flex flex-wrap items-baseline gap-x-3">
    <p
      className="max-w-full truncate text-3xl font-semibold tracking-tight text-(--o-ink)"
      title={text}
    >
      {text}
    </p>
    <p className="oh-note flex items-baseline gap-1">{children}</p>
  </div>
);

const Change = ({
  change,
  days,
}: {
  readonly change: number;
  readonly days: number;
}) => {
  const percent = Math.round(change * 100);
  const Icon = percent > 0 ? ArrowUpIcon : ArrowDownIcon;
  return (
    <span
      className="font-medium text-(--o-ink)"
      title={`Compared with the ${days} days before, not counting today`}
    >
      {percent === 0 ? null : (
        <>
          <Icon aria-hidden className="mr-0.5 inline size-3.5 align-[-2px]" />
          <span className="sr-only">{percent > 0 ? "Up" : "Down"} </span>
        </>
      )}
      {compactNumber(Math.abs(percent), navigator.languages)}%
    </span>
  );
};

const TIMES = new Set([
  "timestamp",
  "created_at",
  "last_seen",
  "last_seen_at",
  "session_start",
  "session_end",
]);

const listColumn = (expression: string): PanelColumn => {
  const [column = "", ...label] = expression.split(/\s+--\s+/u);
  return {
    column,
    ...(label.length === 0 ? {} : { label: label.join(" -- ") }),
    relative: TIMES.has(column),
  };
};

const ISSUES_THAT_FIT = 3;

const issueColumn = (expression: string): PanelColumn => {
  const column = listColumn(expression);
  return column.column === "name"
    ? {
        ...column,
        cell: ({ name, description }) => (
          <RowTitle
            title={cellText(name ?? "Unnamed issue")}
            subtitle={cellText(description)}
          />
        ),
      }
    : column;
};

const tableColumn = ({ column, settings }: ChartAxis): PanelColumn => ({
  column,
  label: settings?.display?.label ?? undefined,
  formatting: settings?.formatting ?? undefined,
});

const Table = ({
  rows,
  columns,
  tall = false,
}: {
  readonly rows: Rows;
  readonly columns: readonly PanelColumn[];
  readonly tall?: boolean;
}) => (
  <PanelTable
    tall={tall}
    rows={rows}
    columns={
      columns.length > 0
        ? columns
        : Object.keys(rows[0] ?? {}).map((column) => ({ column }))
    }
  />
);

const TRENDS: ChartSettings = {
  xAxis: { column: "name" },
  yAxis: [{ column: "value", settings: { display: { label: "Events" } } }],
};

export const isMetric = (query: PanelQuery): boolean =>
  query.kind === "InsightVizNode"
    ? query.source.trendsFilter.display === "BoldNumber"
    : query.kind === "DataVisualizationNode" && query.display === "BoldNumber";

export const isLine = (query: PanelQuery): boolean =>
  query.kind === "InsightVizNode"
    ? query.source.trendsFilter.display === "ActionsLineGraph"
    : query.kind === "DataVisualizationNode" &&
      query.display === "ActionsLineGraph";

const emptyTitle = (query: PanelQuery) =>
  query.kind === "DataTableNode" &&
  query.source.kind === "ErrorTrackingQuery" &&
  query.source.status === "active"
    ? "No open errors"
    : "No matching results";

export const PanelChart = ({
  query,
  rows,
  today,
  timezone,
  createdDay,
}: {
  readonly query: PanelQuery;
  readonly rows: Rows;
  readonly today: string | undefined;
  readonly timezone: string | undefined;
  readonly createdDay: string | undefined;
}) => {
  if (rows.length === 0) {
    return <TileMessage icon={ChartBarIcon} title={emptyTitle(query)} />;
  }
  if (query.kind === "DataTableNode") {
    const columns = query.columns ?? [];
    return query.source.kind === "ErrorTrackingQuery" ? (
      <Table
        rows={rows.slice(0, ISSUES_THAT_FIT)}
        columns={columns.map((column) => issueColumn(column))}
        tall
      />
    ) : (
      <Table
        rows={rows}
        columns={columns.map((column) => listColumn(column))}
      />
    );
  }
  if (query.kind === "InsightVizNode") {
    const { source } = query;
    const { display } = source.trendsFilter;
    if (display === "BoldNumber") {
      const { value, days, daily, change } = numberTrend(
        source,
        rows,
        createdDay,
      );
      return (
        <>
          <Metric text={metricText(value)}>
            {change === undefined ? null : (
              <Change change={change} days={days} />
            )}
            {source.dateRange.date_from === "-1h"
              ? "last hour"
              : `last ${days} ${source.interval === "day" ? "days" : "hours"}`}
          </Metric>
          {daily.length === 0 ? null : (
            <SeriesChart
              settings={TRENDS}
              rows={daily}
              type="line"
              today={today}
              bare
            />
          )}
        </>
      );
    }
    const names = new Set(rows.map((row) => row["name"]));
    return (
      <SeriesChart
        settings={TRENDS}
        rows={rows.map((row) => {
          const sent = cellText(row["name"]);
          const shown = eventNameOf(sent);
          return { ...row, name: names.has(shown) ? sent : shown };
        })}
        type={display === "ActionsLineGraph" ? "line" : "bar"}
        today={today}
        timezone={timezone}
      />
    );
  }
  const settings = query.chartSettings ?? {};
  const display = query.display ?? "ActionsTable";
  if (display === "ActionsTable") {
    return (
      <Table
        rows={rows}
        columns={(query.tableSettings?.columns ?? []).map((column) =>
          tableColumn(column),
        )}
      />
    );
  }
  if (display === "BoldNumber") {
    const [first] = rows;
    const chosen = settings.yAxis?.[0];
    const column = chosen?.column ?? Object.keys(first ?? {})[0] ?? "";
    return (
      <Metric text={metricText(first?.[column], chosen?.settings?.formatting)}>
        {chosen?.settings?.display?.label}
      </Metric>
    );
  }
  return (
    <SeriesChart
      settings={settings}
      rows={rows}
      type={display === "ActionsLineGraph" ? "line" : "bar"}
      stacked={display === "ActionsStackedBar"}
      today={today}
      timezone={timezone}
    />
  );
};
