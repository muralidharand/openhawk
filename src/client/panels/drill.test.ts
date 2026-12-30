import { describe, expect, it } from "@effect/vitest";

import { trendsInsight } from "../../server/api/insight-query.ts";
import { drillOf } from "./drill.ts";
import { template } from "./testing.ts";

const SQL = "/project/$projectId/sql";

describe("the page a chart opens", () => {
  it.each([
    [
      "events-per-day",
      { days: 7, event: "it's" },
      `select toDate(timestamp) as day, count() as events
from events
where timestamp >= today() - interval 7 day and timestamp < today() + interval 1 day
  and event = 'it''s'
group by day
order by day`,
    ],
    [
      "top-events",
      { days: 7 },
      `select event, count() as events
from events
where timestamp >= today() - interval 7 day and timestamp < today() + interval 1 day
group by event
order by events desc
limit 10`,
    ],
    [
      "event-count",
      { days: 7, event: "signup" },
      `select count() as total
from events
where timestamp >= today() - interval 7 day and timestamp < today() + interval 1 day
  and event = 'signup'`,
    ],
  ])("is the SQL behind %s", (kind, options, q) => {
    expect(drillOf(template(kind).build(options))).toEqual({ to: SQL, q });
  });

  it("keeps the chart's date range in SQL that uses {filters}", () => {
    const query = "select count() from events where {filters} -- {filters}";
    const chart = (date_from: string) =>
      drillOf({
        kind: "DataVisualizationNode",
        source: {
          kind: "HogQLQuery",
          query,
          filters: { dateRange: { date_from } },
        },
      });
    expect(chart("-30d")).toEqual({
      to: SQL,
      q: "select count() from events where (timestamp >= today() - interval 30 day and timestamp < today() + interval 1 day) -- {filters}",
    });
    expect(chart("all")).toEqual({ to: SQL, q: query });
  });

  it.each([
    { values: { name: "signup" } },
    { limit: 1 },
    { limit: 1, offset: 1 },
  ])("is none for SQL that needs more than its text: %j", (settings) => {
    const query = "select event from events where event = {name}";
    const chart = (more: object) =>
      drillOf({
        kind: "DataVisualizationNode",
        source: { kind: "HogQLQuery", query, ...more },
      });
    expect(chart(settings)).toBeUndefined();
    expect(chart({ values: {}, limit: null, offset: 0 })).toEqual({
      to: SQL,
      q: query,
    });
  });

  it("is none for a trend that doesn't start at the project's midnight", () => {
    const trend = trendsInsight("BoldNumber", 7, "signup");
    const chart = (dates: object, modifiers: object) =>
      drillOf({
        ...trend,
        source: {
          ...trend.source,
          dateRange: { ...trend.source.dateRange, ...dates },
          modifiers,
        },
      });
    expect(chart({ explicitDate: true }, {})).toBeUndefined();
    expect(chart({}, { convertToProjectTimezone: false })).toBeUndefined();
    expect(
      chart({ explicitDate: false }, { convertToProjectTimezone: true }),
    ).toMatchObject({ to: SQL });
  });

  it("is none for a list of errors in hours, which its page can't show", () => {
    expect(
      drillOf({
        kind: "DataTableNode",
        source: {
          kind: "ErrorTrackingQuery",
          orderBy: "last_seen",
          volumeResolution: 0,
          dateRange: { date_from: "-1h" },
        },
      }),
    ).toBeUndefined();
  });

  it("is the matching list for lists, users and recordings", () => {
    expect(drillOf(template("open-errors").build({}))).toEqual({
      to: "/project/$projectId/errors",
      status: "active",
      range: 7,
    });
    expect(drillOf(template("unique-users").build({ days: 7 }))).toEqual({
      to: "/project/$projectId/people",
    });
    expect(drillOf(template("recordings-per-day").build({ days: 7 }))).toEqual({
      to: "/project/$projectId/recordings",
    });
    expect(
      drillOf({
        kind: "DataTableNode",
        source: {
          kind: "ActorsQuery",
          properties: [{ key: "email", value: "a@example.com" }],
        },
      }),
    ).toEqual({ to: "/project/$projectId/people", q: "a@example.com" });
  });

  it.each([
    [{ key: "email", operator: "is_not", value: "a@example.com" }],
    [{ key: "email", operator: "is_set" }],
    [{ key: "plan", value: "free" }],
    [
      { key: "email", operator: "icontains", value: "@example.com" },
      { key: "email", operator: "is_not", value: "a@example.com" },
    ],
  ] as const)(
    "is none for people that a search can't find: %j",
    (...properties) => {
      expect(
        drillOf({
          kind: "DataTableNode",
          source: { kind: "ActorsQuery", properties },
        }),
      ).toBeUndefined();
    },
  );
});
