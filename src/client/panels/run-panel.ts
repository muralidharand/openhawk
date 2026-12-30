import { Clock, Effect } from "effect";

import { api, queryFamily } from "@/client/api/atoms";
import type { PanelQuery } from "@/client/api/dashboards";
import { dashboardKeys } from "@/client/api/dashboards";
import { runQuery } from "@/client/api/query";
import type { Api } from "@/client/api/request";
import { isCut, retryThrottled, rowsOf, runSql } from "@/client/api/sql";
import type { TrendsResult } from "@/server/api/api-schemas";

import { hoursBefore, hourSpanOf } from "../../shared/dashboard-ranges.ts";
import { countsByDay } from "./number-trend.ts";
import { everyTime } from "./templates.ts";

export interface PanelState {
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  readonly truncated: boolean;
  readonly latest?: string | undefined;
}

type SourceOf<Kind extends PanelQuery["kind"]> = Extract<
  PanelQuery,
  { readonly kind: Kind }
>["source"];

const complete = (rows: PanelState["rows"]): PanelState => ({
  rows,
  truncated: false,
});

const trendsRows = ({ results }: typeof TrendsResult.Type) =>
  results.flatMap(
    ({ data, days, aggregated_value: value, breakdown_value: name }) =>
      value === undefined
        ? days.map((day, at) => ({ name: day, value: data[at] ?? 0 }))
        : [{ name: name ?? "", value }],
  );

const runTrends = (projectId: number, source: SourceOf<"InsightVizNode">) =>
  Effect.map(
    retryThrottled(
      runQuery(
        projectId,
        source,
        (answer): answer is typeof TrendsResult.Type =>
          "resolved_date_range" in answer,
      ),
    ),
    (answer) => ({
      ...complete(trendsRows(answer)),
      latest:
        source.interval === "day" ? undefined : answer.results[0]?.days.at(-1),
    }),
  );

const paging = ({ limit, offset }: SourceOf<"DataTableNode">) => ({
  ...(limit === undefined ? {} : { limit: String(limit) }),
  ...(offset === undefined ? {} : { offset: String(offset) }),
});

const exactStart = (dateFrom: string, now: number) => {
  const span = hourSpanOf(dateFrom);
  return span === undefined
    ? dateFrom
    : new Date(hoursBefore(now, span)).toISOString();
};

const runList = (projectId: number, source: SourceOf<"DataTableNode">) => {
  const params = { project_id: String(projectId) };
  if (source.kind === "ErrorTrackingQuery") {
    const {
      status = "all",
      dateRange,
      orderBy,
      limit = 100,
      offset = 0,
    } = source;
    return Effect.flatMap(Clock.currentTimeMillis, (now) =>
      api((client) =>
        client.projects.queryIssues({
          params,
          payload: {
            status,
            dateRange: { date_from: exactStart(dateRange.date_from, now) },
            orderBy,
            filterTestAccounts: false,
            limit,
            offset,
          },
        }),
      ),
    ).pipe(
      Effect.map(({ results }) =>
        complete(
          results.map(({ aggregations, ...issue }) => ({
            ...issue,
            ...aggregations,
          })),
        ),
      ),
    );
  }
  const { search, properties } = source;
  return api((client) =>
    client.projects.listPersons({
      params,
      query: {
        ...paging(source),
        ...(search === undefined ? {} : { search }),
        ...(properties === undefined
          ? {}
          : { properties: JSON.stringify(properties) }),
      },
    }),
  ).pipe(Effect.map(({ results }) => complete(results)));
};

export const runPanel = (
  projectId: number,
  query: PanelQuery,
): Effect.Effect<PanelState, unknown, Api> => {
  if (query.kind === "InsightVizNode") {
    const { source } = query;
    return runTrends(
      projectId,
      source.trendsFilter.display === "BoldNumber"
        ? countsByDay(source)
        : source,
    );
  }
  if (query.kind === "DataTableNode") {
    return runList(projectId, query.source);
  }
  const {
    kind: _kind,
    query: text,
    limit,
    response: _response,
    ...settings
  } = query.source;
  return Effect.map(
    runSql(projectId, text, limit ?? undefined, settings),
    (result) => ({
      ...everyTime(query, rowsOf(result), result.last_refresh),
      truncated: isCut(result),
    }),
  );
};

export const panelAtom = queryFamily(
  ({
    projectId,
    query,
  }: {
    readonly projectId: number;
    readonly query: PanelQuery;
  }) => runPanel(projectId, query),
  ({ projectId }) => ({ keys: [dashboardKeys.panels(projectId)] }),
);
