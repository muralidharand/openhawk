import type { ComponentProps, ReactNode } from "react";
import { useId } from "react";
import {
  AreaChart,
  BarChart,
  CartesianGrid,
  ComposedChart,
  LineChart,
  ReferenceLine,
  XAxis,
  YAxis,
} from "recharts";

import { Notice } from "@/client/components/optic";
import { cellText } from "@/client/components/table/DataTable";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/client/components/ui/chart";
import type { ChartSettings } from "@/server/api/insight-query";

import { isOpen, mark } from "./chart-marks.tsx";
import type { Drawn, Series } from "./chart-series.ts";
import { CATEGORY, drawnOf, MAX_SERIES, safeColor } from "./chart-series.ts";
import { compactNumber, formatNumber, fullTime, shortTime } from "./format.ts";
import type { PanelState } from "./run-panel.ts";

const dayLabel = (
  value: ReactNode,
  today: string | undefined,
  timezone: string | undefined,
) =>
  typeof value === "string"
    ? `${fullTime(value, navigator.languages, timezone)}${isOpen(value, today) ? " so far" : ""}`
    : value;

const NAME_LENGTH = 24;
const MAX_NAMES = 12;

const nameTick = (value: string) => {
  if (value === "") {
    return "(none)";
  }
  return value.length > NAME_LENGTH
    ? `${value.slice(0, NAME_LENGTH - 1)}…`
    : value;
};

const Frame = ({
  series,
  ...props
}: ComponentProps<typeof ComposedChart> & {
  readonly series: readonly Series[];
}) => {
  if (series.every(({ type }) => type === "line")) {
    return <LineChart {...props} />;
  }
  if (series.every(({ type }) => type === "area")) {
    return <AreaChart {...props} />;
  }
  return series.every(({ type }) => type === "bar") ? (
    <BarChart {...props} />
  ) : (
    <ComposedChart {...props} />
  );
};

type AxisSettings = ChartSettings["leftYAxisSettings"];

const logarithmic = (
  series: readonly Series[],
  points: Drawn["points"],
  goals: readonly number[],
) => {
  const values = points.flatMap((point) =>
    series
      .map(({ key }) => point[key])
      .filter((value) => typeof value === "number"),
  );
  const positive = values.filter((value) => value > 0);
  if (positive.length === 0) {
    return {};
  }
  const placed = [...positive, ...goals].filter((value) => value > 0);
  let smallest = Number.POSITIVE_INFINITY;
  for (const value of placed) {
    smallest = Math.min(smallest, value);
  }
  return {
    scale: "log",
    domain: [10 ** (Math.ceil(Math.log10(smallest)) - 1), "auto"],
    allowDataOverflow: placed.length < values.length + goals.length,
  } as const;
};

const scaleOf = (
  settings: AxisSettings,
  startAtZero: boolean | null | undefined,
  series: readonly Series[],
  points: Drawn["points"],
  goals: readonly number[],
) => {
  if (settings?.scale === "logarithmic") {
    return logarithmic(series, points, goals);
  }
  return startAtZero === false ? ({ domain: ["auto", "auto"] } as const) : {};
};

const axisTick = (series: readonly Series[], share: boolean) => {
  const formatting = series[0]?.formatting;
  return (value: number) => {
    if (share) {
      return `${Math.round(value * 100)}%`;
    }
    return formatting === undefined || formatting === null
      ? compactNumber(value, navigator.languages)
      : formatNumber(value, formatting, navigator.languages);
  };
};

const isWhole = (series: readonly Series[], points: Drawn["points"]) =>
  points.every((point) =>
    series.every(({ key }) => {
      const value = point[key];
      return typeof value !== "number" || Number.isInteger(value);
    }),
  );

const valueText = (series: readonly Series[], key: unknown, value: unknown) =>
  typeof value === "number"
    ? formatNumber(
        value,
        series.find((each) => each.key === key)?.formatting,
        navigator.languages,
      )
    : cellText(value);

const filledWhenAlone = (drawn: Drawn): Drawn => {
  const [only, ...others] = drawn.series;
  return only?.type === "line" && others.length === 0
    ? { ...drawn, series: [{ ...only, type: "area" }] }
    : drawn;
};

export const SeriesChart = ({
  settings,
  rows,
  type,
  stacked = false,
  today,
  timezone,
  bare = false,
}: {
  readonly settings: ChartSettings;
  readonly rows: PanelState["rows"];
  readonly type: "line" | "bar";
  readonly stacked?: boolean;
  readonly today: string | undefined;
  readonly timezone?: string | undefined;
  readonly bare?: boolean;
}) => {
  const id = useId();
  const found = filledWhenAlone(drawnOf(settings, rows, type));
  const { series, points } = found;
  if (series.length === 0) {
    return (
      <div className="o-chart-empty">
        This chart has no number column to draw.
      </div>
    );
  }
  const flat =
    found.named && series.every((each) => each.type === "bar") && !stacked;
  const drawn = { ...found, named: flat };
  const share = stacked && settings.stackBars100 === true;
  const left = settings.leftYAxisSettings;
  const goals = settings.goalLines ?? [];
  const goalAxis = series[0]?.axis ?? "left";
  const config = Object.fromEntries(
    series.map(({ key, label, color }) => [key, { label, color }]),
  );
  const measureAxis = (side: "left" | "right") => {
    const own = series.filter(({ axis }) => axis === side);
    const chosen = side === "left" ? left : settings.rightYAxisSettings;
    const zero =
      chosen?.startAtZero ?? (side === "left" ? settings.yAxisAtZero : null);
    return own.length === 0 ? null : (
      <YAxis
        key={side}
        yAxisId={side}
        orientation={side}
        hide={bare}
        tickCount={3}
        tickLine={false}
        axisLine={settings.showYAxisBorder === true}
        width="auto"
        tick={chosen?.showTicks !== false}
        tickFormatter={axisTick(own, share)}
        allowDecimals={share || !isWhole(own, points)}
        {...scaleOf(
          chosen,
          zero,
          own,
          points,
          side === goalAxis ? goals.map(({ value }) => value) : [],
        )}
        {...(chosen?.label === undefined || chosen.label === null
          ? {}
          : {
              label: {
                value: chosen.label,
                angle: -90,
                position: "insideLeft",
              },
            })}
      />
    );
  };
  return (
    <>
      <ChartContainer
        config={config}
        className="min-h-0 flex-1 [&_.recharts-surface]:overflow-visible"
      >
        <Frame
          series={series}
          data={[...points]}
          accessibilityLayer
          margin={
            bare
              ? { top: 5, right: 0, bottom: 5, left: 0 }
              : { top: 8, right: 0, bottom: 0, left: 5 }
          }
          {...(flat ? { layout: "vertical" as const } : {})}
          {...(share ? { stackOffset: "expand" as const } : {})}
        >
          {bare || left?.showGridLines === false ? null : (
            <CartesianGrid
              {...(flat ? { horizontal: false } : { vertical: false })}
              {...(flat
                ? {}
                : {
                    yAxisId: series.some(({ axis }) => axis === "left")
                      ? "left"
                      : "right",
                  })}
            />
          )}
          {flat ? (
            <>
              <XAxis
                type="number"
                tickLine={false}
                axisLine={false}
                tickFormatter={axisTick(series, false)}
                allowDecimals={!isWhole(series, points)}
              />
              <YAxis
                type="category"
                dataKey={CATEGORY}
                tickLine={false}
                axisLine={false}
                width="auto"
                interval={points.length > MAX_NAMES ? "preserveStart" : 0}
                tickFormatter={nameTick}
              />
            </>
          ) : (
            <>
              <XAxis
                dataKey={CATEGORY}
                hide={bare}
                tickLine={false}
                tickMargin={4}
                axisLine={settings.showXAxisBorder === true}
                tick={settings.showXAxisTicks !== false}
                interval={
                  found.named ? "preserveEnd" : "equidistantPreserveEnd"
                }
                minTickGap={type === "line" ? 24 : 8}
                tickFormatter={
                  found.named
                    ? nameTick
                    : (value: string) =>
                        shortTime(value, navigator.languages, timezone)
                }
                {...(settings.xAxisLabel === undefined ||
                settings.xAxisLabel === null
                  ? {}
                  : {
                      height: 44,
                      label: {
                        value: settings.xAxisLabel,
                        position: "insideBottom",
                      },
                    })}
              />
              {measureAxis("left")}
              {measureAxis("right")}
            </>
          )}
          <ChartTooltip
            content={
              <ChartTooltipContent
                {...(found.named
                  ? {}
                  : {
                      labelFormatter: (label: ReactNode) =>
                        dayLabel(label, today, timezone),
                    })}
                valueFormatter={(value, item) =>
                  valueText(series, item.dataKey, value)
                }
              />
            }
          />
          {goals.map(({ label, value, borderColor, displayLabel }, at) => (
            <ReferenceLine
              key={`${label}-${String(at)}`}
              {...(flat ? { x: value } : { y: value, yAxisId: goalAxis })}
              ifOverflow="extendDomain"
              stroke={safeColor(borderColor, at + 1)}
              strokeDasharray="4 4"
              {...(displayLabel === false
                ? {}
                : { label: { value: label, position: "insideTopRight" } })}
            />
          ))}
          {series.map((each) =>
            mark(each, drawn, {
              id,
              today,
              stacked,
              values: settings.showValuesOnSeries === true,
            }),
          )}
        </Frame>
      </ChartContainer>
      {found.cut === undefined ? null : (
        <Notice tone="info" className="mt-3! flex-none">
          Showing the {MAX_SERIES} largest of {found.cut} breakdown values.
        </Notice>
      )}
      {settings.showLegend === true ? (
        <ul
          className="oh-note flex max-h-12 flex-none flex-wrap gap-x-4 overflow-y-auto pt-2"
          aria-label="Legend"
        >
          {series.map(({ key, label, color }) => (
            <li key={key} className="flex items-center gap-1.5">
              <span
                aria-hidden
                className="size-2.5 rounded-[2px]"
                style={{ background: color }}
              />
              {label}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
};
