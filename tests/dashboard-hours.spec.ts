import type { Page } from "@playwright/test";
import { Context, Effect, Layer, Schema } from "effect";
import { chromium, Playwright } from "effect-playwright";
import { expect, test } from "effect-playwright/test";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { template } from "../src/client/panels/testing.ts";
import { pickDateRange } from "./date-range.ts";
import {
  apiJson,
  capture,
  E2EProject,
  e2eProject,
  lakeRows,
  OPENHAWK_URL,
  newPage,
  poll,
} from "./openhawk.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const EVENT = "mcp_request";
const AGO = [2 * MINUTE, 50 * MINUTE, 70 * MINUTE, 23 * HOUR, 25 * HOUR];
const COUNTS = { "Last hour": 2, "Last 24 hours": 4, "Last 7 days": 5 };

const Dashboards = Schema.Struct({
  results: Schema.Array(Schema.Struct({ id: Schema.Number })),
});

class Board extends Context.Service<
  Board,
  { readonly activeHours: number; readonly browser: Playwright.Browser }
>()("openhawk/tests/dashboard-hours/Board") {}

const addChart = (name: string, kind: string, dashboards: readonly number[]) =>
  Effect.gen(function* add() {
    const project = yield* E2EProject;
    const saved = yield* HttpClient.execute(
      HttpClientRequest.post(
        `${OPENHAWK_URL}/api/projects/${project.id}/insights`,
      ).pipe(
        HttpClientRequest.bearerToken(project.apiKey),
        HttpClientRequest.bodyJsonUnsafe({
          name,
          dashboards,
          query: template(kind).build({ days: 30, event: EVENT }),
        }),
      ),
    ).pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
    yield* saved.text;
  });

const plotted = async (ui: Page, name: string) => {
  const tile = ui.getByRole("article", { name });
  const ticks = await tile
    .locator(".recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value")
    .evaluateAll((nodes) =>
      nodes.map((node) => ({
        top: node.getBoundingClientRect().top,
        value: Number(node.textContent),
      })),
    );
  const path = await tile
    .locator(".recharts-line-curve")
    .first()
    .getAttribute("d");
  const [zero, next] = ticks;
  const heights = (path?.match(/[\d.]+/gu) ?? [])
    .filter((_number, at) => at % 6 === 1)
    .map(Number);
  const floor = Math.max(...heights);
  const unit =
    ((zero?.top ?? 0) - (next?.top ?? 0)) /
    ((next?.value ?? 0) - (zero?.value ?? 0));
  let total = 0;
  for (const height of heights) {
    total += Math.round((floor - height) / unit);
  }
  return { points: heights.length, total };
};

const board = Layer.effect(
  Board,
  Effect.gen(function* seed() {
    const now = Date.now();
    for (const ago of AGO) {
      yield* capture(EVENT, "hours-user", new Date(now - ago).toISOString());
    }
    yield* poll(lakeRows("select uuid from events"), (events) => {
      expect(events).toHaveLength(AGO.length);
    });
    const { results } = yield* apiJson("/dashboards/", Dashboards);
    const ids = results.map(({ id }) => id);
    yield* addChart("MCP requests", "event-count", ids);
    yield* addChart("Unique users", "unique-users", ids);
    const playwright = yield* Playwright.Playwright;
    const day = AGO.filter((ago) => ago < 24 * HOUR);
    return {
      browser: yield* playwright.launchScoped(chromium),
      activeHours: new Set(day.map((ago) => Math.floor((now - ago) / HOUR)))
        .size,
    };
  }),
).pipe(Layer.provide(Playwright.layer));

test.describe(() => {
  test.layer(Layer.provideMerge(board, e2eProject("e2e-dashboard-hours")))(
    (it) => {
      it.effect(
        "counts the last hour and the last 24 hours back from now, and keeps the range in the URL",
        () =>
          Effect.gen(function* run() {
            const { activeHours, browser } = yield* Board;
            const project = yield* E2EProject;
            const page = yield* newPage.pipe(
              Effect.provideService(Playwright.Browser, browser),
            );
            yield* page.goto(`${OPENHAWK_URL}/project/${project.id}`);
            const showsCount = (count: number, range: string) =>
              page.use(async (ui) => {
                const number = ui.getByRole("article", {
                  name: "MCP requests",
                });
                await expect(
                  number.getByText(String(count), { exact: true }),
                ).toBeVisible();
                await expect(number).toContainText(range.toLowerCase());
              });
            yield* showsCount(AGO.length, "Last 30 days");
            for (const [range, count] of Object.entries(COUNTS)) {
              yield* page.use((ui) => pickDateRange(ui, range));
              yield* showsCount(count, range);
            }
            yield* page.use(async (ui) => {
              await pickDateRange(ui, "Last hour");
              await expect(ui).toHaveURL(/[?&]range=1h/u);
              await expect
                .poll(async () => plotted(ui, "Events per minute"))
                .toEqual({ points: 61, total: 2 });
              await expect
                .poll(async () => plotted(ui, "Unique users"))
                .toEqual({ points: 61, total: 2 });
              await ui.reload();
            });
            yield* showsCount(COUNTS["Last hour"], "Last hour");
            yield* page.use(async (ui) => {
              await pickDateRange(ui, "Last 24 hours");
              await expect
                .poll(async () => plotted(ui, "Events per hour"))
                .toEqual({ points: 25, total: 4 });
              await expect
                .poll(async () => plotted(ui, "Unique users"))
                .toEqual({ points: 25, total: activeHours });
              await expect(
                ui.getByRole("article").getByText("This chart can't be shown"),
              ).toHaveCount(0);
            });
          }),
      );
    },
  );
});
