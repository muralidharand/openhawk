import type { PanelQuery } from "@/client/api/dashboards";

import type { PanelState } from "./run-panel.ts";

type TrendsSource = Extract<
  PanelQuery,
  { readonly kind: "InsightVizNode" }
>["source"];

const daysOf = ({ dateRange }: TrendsSource) =>
  Number(dateRange.date_from.slice(1, -1));

const isWholeDays = ({ dateRange, interval }: TrendsSource) =>
  interval === "day" && dateRange.explicitDate !== true;

export const countsByDay = (source: TrendsSource): TrendsSource =>
  isWholeDays(source)
    ? {
        ...source,
        dateRange: {
          ...source.dateRange,
          date_from: `-${daysOf(source) * 2}d`,
        },
        trendsFilter: { display: "ActionsLineGraph" },
      }
    : source;

const totalOf = (rows: PanelState["rows"]) => {
  let total = 0;
  for (const { value } of rows) {
    total += Number(value);
  }
  return total;
};

export const numberTrend = (
  source: TrendsSource,
  rows: PanelState["rows"],
  createdDay?: string,
) => {
  const days = daysOf(source);
  if (!isWholeDays(source)) {
    return { days, value: totalOf(rows), daily: [], change: undefined };
  }
  const earlier = rows.slice(0, days);
  const daily = rows.slice(days);
  const firstDay = String(earlier[0]?.["name"]);
  const covered =
    createdDay !== undefined &&
    (createdDay < firstDay ||
      (createdDay > firstDay && Number(earlier[0]?.["value"]) > 0));
  const previous = totalOf(earlier);
  return {
    days,
    value: totalOf(daily),
    daily,
    change:
      covered && previous > 0
        ? (totalOf(daily.slice(0, days)) - previous) / previous
        : undefined,
  };
};
