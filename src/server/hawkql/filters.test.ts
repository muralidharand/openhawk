import { describe, expect, it } from "@effect/vitest";

import { compiled } from "./compile/testing.ts";
import { filtersPlaceholder } from "./filters.ts";

const NOW = "2026-12-15T12:00:00.000000Z";
const QUERY = "select count() as n from events where {filters}";

const rangeOf = (dateFrom: string, now = NOW, timezone = "UTC") =>
  compiled(QUERY, {
    now,
    timezone,
    params: new Map([
      [
        "filters",
        filtersPlaceholder(
          { dateRange: { date_from: dateFrom } },
          { now, timezone },
        ),
      ],
    ]),
  }).range;

describe("the events range of a query that uses {filters}", () => {
  it.each([
    ["-1d", "2026-12-14T00:00:00.000Z"],
    ["-7d", "2026-12-08T00:00:00.000Z"],
    ["-30d", "2026-11-15T00:00:00.000Z"],
  ])("reads only the days of %s", (dateFrom, lower) => {
    expect(rangeOf(dateFrom)).toEqual({
      lower,
      upper: "2026-12-16T00:00:00.000Z",
    });
  });

  it.each([
    [
      "America/New_York",
      "2026-03-09T03:30:00.000000Z",
      "2026-03-07T05:00:00.000Z",
      "2026-03-09T04:00:00.000Z",
    ],
    [
      "America/New_York",
      "2026-03-09T12:00:00.000000Z",
      "2026-03-08T05:00:00.000Z",
      "2026-03-10T04:00:00.000Z",
    ],
    [
      "Asia/Kolkata",
      "2026-12-15T19:00:00.000000Z",
      "2026-12-14T18:30:00.000Z",
      "2026-12-16T18:30:00.000Z",
    ],
    [
      "America/Santiago",
      "2026-09-06T03:45:00.000000Z",
      "2026-09-04T04:00:00.000Z",
      "2026-09-06T04:00:00.000Z",
    ],
    [
      "America/Santiago",
      "2026-09-07T12:00:00.000000Z",
      "2026-09-06T04:00:00.000Z",
      "2026-09-08T03:00:00.000Z",
    ],
    [
      "America/Santiago",
      "2026-04-04T12:00:00.000000Z",
      "2026-04-03T03:00:00.000Z",
      "2026-04-05T04:00:00.000Z",
    ],
    [
      "America/Havana",
      "2026-10-31T12:00:00.000000Z",
      "2026-10-30T04:00:00.000Z",
      "2026-11-01T04:00:00.000Z",
    ],
  ])("cuts days in %s at %s", (timezone, now, lower, upper) => {
    expect(rangeOf("-1d", now, timezone)).toEqual({ lower, upper });
  });

  it("counts hours back from now, even across a clock change", () => {
    expect(
      rangeOf("-24h", "2026-03-08T07:30:00.500000Z", "America/New_York"),
    ).toEqual({
      lower: "2026-03-07T07:30:00.500Z",
      upper: "2026-03-08T07:30:00.500Z",
    });
  });

  it("reads every day when the range is all", () => {
    expect(rangeOf("all")).toEqual({});
  });
});
