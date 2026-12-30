import { beforeEach, expect, layer } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import type { PanelQuery } from "@/client/api/dashboards";
import type { Respond } from "@/client/api/request";
import { ORIGIN, fakeApi } from "@/client/api/testing/fake-api";
import { DEFAULT_INSIGHTS } from "@/server/api/insight-query";

import { runPanel } from "./run-panel.ts";
import { template } from "./testing.ts";

let asked: string[] = [];
let sentBodies: string[] = [];
let hasMore: boolean | null = false;
let sent: readonly (readonly unknown[])[] = [];
let busy = 0;

const answer = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });

const fakeServer: Respond = async (request) => {
  const url = new URL(request.url);
  asked.push(`${url.pathname}${url.search}`);
  if (busy > 0) {
    busy -= 1;
    return new Response(
      JSON.stringify({
        type: "throttled_error",
        code: "throttled",
        detail: "Too many SQL queries are running.",
        attr: null,
      }),
      { status: 429, headers: { "content-type": "application/json" } },
    );
  }
  const body = await request.text();
  sentBodies.push(body);
  return body.includes("TrendsQuery")
    ? answer({
        results: [
          {
            data: [7, 0],
            labels: ["1-Dec-2026", "2-Dec-2026"],
            days: ["2026-12-01", "2026-12-02"],
            count: 7,
            label: "All events",
            order: 0,
            custom_name: null,
          },
        ],
        resolved_date_range: {
          date_from: "2026-11-02T00:00:00.000Z",
          date_to: "2026-12-02T00:00:00.000Z",
        },
      })
    : answer({
        columns: ["day", "events"],
        types: [
          ["day", "text"],
          ["events", "int8"],
        ],
        results: sent,
        hasMore,
        limit: 10_000,
        offset: 0,
        query: "select * from events",
        ...(body.includes('"-1h"')
          ? { last_refresh: "2026-12-28T12:06:59.900Z" }
          : {}),
      });
};

const perDay = () => {
  const insight = DEFAULT_INSIGHTS.find(
    (each) => each.name === "Events per day",
  );
  if (insight === undefined) {
    throw new Error("no default insight Events per day");
  }
  return insight.query;
};

beforeEach(() => {
  asked = [];
  sentBodies = [];
  hasMore = false;
  sent = [["2026-12-01", 7]];
  busy = 0;
});

const table = (query: string): PanelQuery => ({
  kind: "DataVisualizationNode",
  source: { kind: "HawkQLQuery", query, limit: 10_000 },
});

const TREND_ROWS = [
  { name: "2026-12-01", value: 7 },
  { name: "2026-12-02", value: 0 },
];

layer(fakeApi(ORIGIN, fakeServer))("a dashboard chart", (it) => {
  it.effect("keeps the SQL result limit warning on a SQL chart", () =>
    Effect.gen(function* test() {
      hasMore = true;
      expect(yield* runPanel(1, table("select * from events"))).toEqual({
        rows: [{ day: "2026-12-01", events: 7 }],
        truncated: true,
      });
      expect(asked).toEqual(["/api/projects/1/query"]);
    }),
  );

  it.effect("warns when the 50,000-row cap cut the query's own LIMIT", () =>
    Effect.gen(function* test() {
      hasMore = null;
      sent = Array.from({ length: 50_000 }, () => ["2026-12-01", 7]);
      expect(
        yield* runPanel(1, table("select * from events limit 200000")),
      ).toMatchObject({ truncated: true });
    }),
  );

  it.effect("sends a SQL chart's limit and offset", () =>
    Effect.gen(function* test() {
      const source = {
        kind: "HogQLQuery" as const,
        query: "select 1",
        limit: 1,
        offset: 1,
      };
      yield* runPanel(1, { kind: "DataVisualizationNode", source });
      expect(sentBodies.map((body): unknown => JSON.parse(body))).toEqual([
        { query: source },
      ]);
    }),
  );

  it.effect("sends the settings saved with a SQL chart", () =>
    Effect.gen(function* test() {
      const source = {
        kind: "HogQLQuery" as const,
        query: "select 1 where {filters}",
        filters: { dateRange: { date_from: "-7d", explicitDate: true } },
        modifiers: { convertToProjectTimezone: false },
        connectionId: "0193-warehouse",
        executionTarget: "managed_trino",
        sendRawQuery: true,
        variables: { "0193-plan": { code_name: "plan", value: "pro" } },
      };
      yield* runPanel(1, {
        kind: "DataVisualizationNode",
        source: { ...source, response: { results: [["cached"]] } },
      });
      expect(sentBodies.map((body): unknown => JSON.parse(body))).toEqual([
        { query: source },
      ]);
    }),
  );

  it.effect("sends a trend as saved and shows its empty days as zero", () =>
    Effect.gen(function* test() {
      const query = perDay();
      expect(yield* runPanel(1, query)).toEqual({
        rows: TREND_ROWS,
        truncated: false,
      });
      expect(sentBodies.map((body): unknown => JSON.parse(body))).toEqual([
        { query: query.source },
      ]);
    }),
  );

  it.effect("keeps the first and last minute of a late answer", () =>
    Effect.gen(function* test() {
      sent = [
        ["2026-12-28T11:06:00Z", 3],
        ["2026-12-28T12:06:00Z", 4],
      ];
      yield* TestClock.setTime(Date.parse("2026-12-28T12:07:01.000Z"));
      const { rows, latest } = yield* runPanel(
        1,
        template("unique-users").build({ days: "1h" }),
      );
      expect(rows).toHaveLength(61);
      expect(rows[0]).toEqual({ day: "2026-12-28T11:06:00Z", events: 3 });
      expect(rows[1]).toEqual({ day: "2026-12-28T11:07:00Z", value: 0 });
      expect(rows[60]).toEqual({ day: "2026-12-28T12:06:00Z", events: 4 });
      expect(latest).toBe("2026-12-28T12:06:00Z");
    }),
  );

  it.effect("asks for the open errors of exactly the last hour", () =>
    Effect.gen(function* test() {
      const source = {
        kind: "ErrorTrackingQuery" as const,
        orderBy: "last_seen" as const,
        volumeResolution: 0,
      };
      yield* TestClock.setTime(Date.parse("2026-12-28T12:06:30.500Z"));
      for (const date_from of ["-1h", "-7d"] as const) {
        yield* Effect.ignore(
          runPanel(1, {
            kind: "DataTableNode",
            source: { ...source, dateRange: { date_from } },
          }),
        );
      }
      expect(sentBodies.map((body): unknown => JSON.parse(body))).toMatchObject(
        [
          { dateRange: { date_from: "2026-12-28T11:06:30.500Z" } },
          { dateRange: { date_from: "-7d" } },
        ],
      );
    }),
  );

  it.effect("loads a number chart with one request", () =>
    Effect.gen(function* test() {
      const { build } = template("event-count");
      yield* runPanel(1, build({ days: 30, event: "signup" }));
      const daily = template("events-per-day").build({
        days: 60,
        event: "signup",
      });
      expect(sentBodies.map((body): unknown => JSON.parse(body))).toEqual([
        { query: daily.source },
      ]);
    }),
  );

  it.effect("asks for a trend again when every query slot is busy", () =>
    Effect.gen(function* test() {
      busy = 1;
      const reading = yield* Effect.forkChild(runPanel(1, perDay()));
      yield* TestClock.adjust(400);
      expect(yield* Fiber.join(reading)).toMatchObject({ rows: TREND_ROWS });
      expect(asked).toHaveLength(2);
    }),
  );
});
