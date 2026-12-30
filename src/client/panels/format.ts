import { dayLabel, timeOfDay } from "@/client/lib/dates";
import type { Formatting } from "@/server/api/insight-query";

const ISO_DAY = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})$/u;

const MOMENT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;
const MAX_FRACTION_DIGITS = 20;
const DOUBLE_DIGITS = 15;
const TINY = 1e-6;

const calendarDay = (value: string): Date | undefined => {
  const parts = ISO_DAY.exec(value)?.groups;
  if (parts === undefined) {
    return undefined;
  }
  const { year, month, day } = parts;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return date.getUTCFullYear() === Number(year) &&
    date.getUTCMonth() === Number(month) - 1 &&
    date.getUTCDate() === Number(day)
    ? date
    : undefined;
};

const dayText = (
  value: string,
  locales: Intl.LocalesArgument,
  options: Intl.DateTimeFormatOptions,
): string =>
  calendarDay(value)?.toLocaleDateString(locales, {
    ...options,
    timeZone: "UTC",
  }) ?? value;

export const shortDay = (value: string, locales: Intl.LocalesArgument) =>
  dayText(value, locales, { month: "short", day: "numeric" });

export const fullDay = (value: string, locales: Intl.LocalesArgument) =>
  dayText(value, locales, { month: "short", day: "numeric", year: "numeric" });

const timeText = (
  value: string,
  locales: Intl.LocalesArgument,
  options: Intl.DateTimeFormatOptions,
) =>
  new Date(value).toLocaleString(locales, {
    ...options,
    hour: "numeric",
    minute: "2-digit",
  });

export const shortTime = (
  value: string,
  locales: Intl.LocalesArgument,
  timeZone?: string,
) =>
  timeZone !== undefined && MOMENT.test(value)
    ? timeText(value, locales, { timeZone })
    : shortDay(value, locales);

export const fullTime = (
  value: string,
  locales: Intl.LocalesArgument,
  timeZone?: string,
) =>
  timeZone !== undefined && MOMENT.test(value)
    ? timeText(value, locales, {
        month: "short",
        day: "numeric",
        timeZone,
        timeZoneName: "short",
      })
    : fullDay(value, locales);

export const momentText = (value: unknown): string | undefined => {
  if (typeof value !== "string" || !MOMENT.test(value)) {
    return undefined;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? undefined
    : `${dayLabel(date)}, ${timeOfDay(value)}`;
};

export const compactNumber = (
  value: number,
  locales: Intl.LocalesArgument,
): string => value.toLocaleString(locales, { notation: "compact" });

export const fullNumber = (
  value: number,
  locales: Intl.LocalesArgument,
): string =>
  Math.abs(value) < TINY && Number(value.toFixed(MAX_FRACTION_DIGITS)) !== value
    ? String(value)
    : value.toLocaleString(locales, {
        maximumFractionDigits: MAX_FRACTION_DIGITS,
      });

const styled = (
  value: number,
  { style, decimalPlaces }: Formatting,
  locales: Intl.LocalesArgument,
): string => {
  if (style === "short") {
    return compactNumber(value, locales);
  }
  if (style === "none") {
    return typeof decimalPlaces === "number"
      ? value.toFixed(decimalPlaces)
      : String(value);
  }
  const text =
    typeof decimalPlaces === "number"
      ? value.toLocaleString(locales, {
          minimumFractionDigits: decimalPlaces,
          maximumFractionDigits: decimalPlaces,
        })
      : fullNumber(value, locales);
  return style === "percent" ? `${text}%` : text;
};

export const scaled = (
  value: number,
  formatting: Formatting | null | undefined,
): number =>
  formatting?.style === "percent"
    ? Number((value * 100).toPrecision(DOUBLE_DIGITS))
    : value;

export const formatNumber = (
  value: number,
  formatting: Formatting | null | undefined,
  locales: Intl.LocalesArgument,
): string =>
  `${formatting?.prefix ?? ""}${styled(value, formatting ?? {}, locales)}${formatting?.suffix ?? ""}`;

export const isNumberColumn = (values: readonly unknown[]): boolean =>
  values.some((value) => typeof value === "number") &&
  values.every((value) => value === null || typeof value === "number");
