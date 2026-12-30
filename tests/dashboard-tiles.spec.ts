import type { Locator, Page, Route } from "@playwright/test";
import { Context, Effect, Layer, Schema } from "effect";
import { chromium, Playwright } from "effect-playwright";
import { expect, test } from "effect-playwright/test";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { pickDateRange } from "./date-range.ts";
import {
  capture,
  E2EProject,
  e2eProject,
  OPENHAWK_URL,
  waitForStream,
} from "./openhawk.ts";

const CHARTS_DASHBOARD = "Shop charts";
const LINE = "Views per day";
const LINE_LABEL = "Page views";
const METRIC = "Orders";
const PANEL_DATA = /\/api\/projects\/\d+\/(?:error_tracking\/)?query/u;
const QUERY_PATH = /\/api\/projects\/\d+\/query/u;
const DEFAULT_TILES = ["Events per day", "Top events", "Open errors"];
const BUSY = {
  type: "server_error",
  code: "clickhouse_at_capacity",
  detail: "Basin query failed",
  attr: null,
};

const Created = Schema.Struct({ id: Schema.Number });

class Board extends Context.Service<
  Board,
  { readonly browser: Playwright.Browser; readonly charts: number }
>()("openhawk/tests/dashboard-tiles/Board") {}

class Browser extends Context.Service<
  Browser,
  { readonly browser: Playwright.Browser }
>()("openhawk/tests/dashboard-tiles/Browser") {}

const post = (path: string, body: unknown) =>
  Effect.gen(function* send() {
    const project = yield* E2EProject;
    const response = yield* HttpClient.execute(
      HttpClientRequest.post(
        `${OPENHAWK_URL}/api/projects/${project.id}${path}`,
      ).pipe(
        HttpClientRequest.bearerToken(project.apiKey),
        HttpClientRequest.bodyJsonUnsafe(body),
      ),
    ).pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
    return yield* HttpClientResponse.schemaBodyJson(Created)(response);
  });

const sqlChart = (query: string, display: string, chartSettings: object) => ({
  kind: "DataVisualizationNode",
  source: { kind: "HawkQLQuery", query },
  display,
  chartSettings,
});

const board = Layer.effect(
  Board,
  Effect.gen(function* seed() {
    const project = yield* E2EProject;
    yield* capture("$pageview", "tiles-user", new Date().toISOString());
    yield* waitForStream(project.id);
    const charts = yield* post("/dashboards/", { name: CHARTS_DASHBOARD });
    yield* post("/insights", {
      name: LINE,
      dashboards: [charts.id],
      query: sqlChart(
        "select '2026-11-23' as day, 8000 as value",
        "ActionsLineGraph",
        {
          xAxis: { column: "day" },
          yAxis: [
            { column: "value", settings: { display: { label: LINE_LABEL } } },
          ],
        },
      ),
    });
    yield* post("/insights", {
      name: METRIC,
      dashboards: [charts.id],
      query: sqlChart("select 4217 as total", "BoldNumber", {
        yAxis: [{ column: "total" }],
      }),
    });
    const playwright = yield* Playwright.Playwright;
    return {
      browser: yield* playwright.launchScoped(chromium),
      charts: charts.id,
    };
  }),
).pipe(Layer.provide(Playwright.layer));

const openBoard = (dashboard: number | null) =>
  Effect.gen(function* open() {
    const { browser } = yield* Board;
    const project = yield* E2EProject;
    const page = yield* Effect.acquireRelease(
      browser.newPage({
        locale: "en-US",
        viewport: { width: 1280, height: 800 },
        permissions: ["local-network-access"],
      }),
      (opened) => Effect.ignore(opened.close),
    );
    return {
      page,
      home: `${OPENHAWK_URL}/project/${project.id}${dashboard === null ? "" : `?dashboard=${dashboard}`}`,
    };
  });

const axisTicks = (tile: Locator, axis: "xAxis" | "yAxis") =>
  tile
    .locator(
      `.recharts-${axis}-tick-labels .recharts-cartesian-axis-tick-value`,
    )
    .allTextContents();

const tileHeights = async (ui: Page) =>
  Promise.all(
    DEFAULT_TILES.map(
      async (name) =>
        (await ui.getByRole("article", { name }).boundingBox())?.height ?? 0,
    ),
  );

const sizeOf = (locator: Locator) =>
  locator.evaluate((node) =>
    Number.parseFloat(getComputedStyle(node).fontSize),
  );

const top = async (locator: Locator) =>
  (await locator.boundingBox())?.y ?? Number.NaN;

const textLeft = (locator: Locator) =>
  locator.evaluate((node) => {
    const text = [...node.childNodes].find(
      (child) => child.nodeType === Node.TEXT_NODE,
    );
    const range = document.createRange();
    range.selectNodeContents(text ?? node);
    return range.getBoundingClientRect().left;
  });

test.describe(() => {
  test.layer(Layer.provideMerge(board, e2eProject("e2e-dashboard-tiles")))(
    (it) => {
      it.effect(
        "labels chart axes with short dates and compact numbers, without a one-series legend",
        () =>
          Effect.gen(function* run() {
            const { charts } = yield* Board;
            const { page, home } = yield* openBoard(charts);
            yield* page.goto(home);
            yield* page.use(async (ui) => {
              const tile = ui.getByRole("article", { name: LINE });
              await expect(tile.locator(".recharts-surface")).toBeVisible();
              expect(await axisTicks(tile, "xAxis")).toEqual(["Nov 23"]);
              const values = await axisTicks(tile, "yAxis");
              expect(values).toContain("8K");
              expect(values.filter((value) => /\d{4}/u.test(value))).toEqual(
                [],
              );
              await expect(tile).not.toContainText(LINE_LABEL);
            });
          }),
      );

      it.effect("draws axis labels in the quiet text color", () =>
        Effect.gen(function* run() {
          const { charts } = yield* Board;
          const { page, home } = yield* openBoard(charts);
          yield* page.goto(home);
          yield* page.use(async (ui) => {
            await ui.emulateMedia({ colorScheme: "dark" });
            const tile = ui.getByRole("article", { name: LINE });
            const label = tile
              .locator(".recharts-cartesian-axis-tick-value")
              .first();
            await expect(label).toBeVisible();
            const quiet = await tile.evaluate((node) => {
              const probe = node.appendChild(document.createElement("i"));
              probe.style.color = "var(--o-ink-3)";
              const { color } = getComputedStyle(probe);
              probe.remove();
              return color;
            });
            await expect(label).toHaveCSS("fill", quiet);
          });
        }),
      );

      it.effect("sets a number larger than any other text on the page", () =>
        Effect.gen(function* run() {
          const { charts } = yield* Board;
          const { page, home } = yield* openBoard(charts);
          yield* page.goto(home);
          yield* page.use(async (ui) => {
            const value = ui
              .getByRole("article", { name: METRIC })
              .getByText("4,217", { exact: true });
            await expect(value).toBeVisible();
            expect(await sizeOf(value)).toBeGreaterThan(
              await sizeOf(ui.getByRole("heading", { level: 1 })),
            );
          });
        }),
      );

      it.effect(
        "keeps a tile's chart on screen, dimmed, while a new range loads",
        () =>
          Effect.gen(function* run() {
            const { page, home } = yield* openBoard(null);
            yield* page.goto(home);
            yield* page.use(async (ui) => {
              const tile = ui.getByRole("article", { name: "Events per day" });
              const chart = tile.locator(".recharts-surface");
              await expect(chart).toBeVisible();
              const held: Route[] = [];
              await ui.route(QUERY_PATH, (route) => {
                held.push(route);
              });
              await pickDateRange(ui, "Last 7 days");
              await expect.poll(() => held.length).toBeGreaterThan(0);
              const busy = tile.locator('[aria-busy="true"]');
              await expect(busy).toHaveCSS("opacity", "0.6");
              await expect(busy.locator(".recharts-surface")).toBeVisible();
              await Promise.all(held.map(async (route) => route.continue()));
              await ui.unroute(QUERY_PATH);
              await expect(busy).toHaveCount(0);
              await expect(chart).toBeVisible();
            });
          }),
      );

      it.effect("keeps every tile's height when its data fails", () =>
        Effect.gen(function* run() {
          const loaded = yield* openBoard(null);
          yield* loaded.page.goto(loaded.home);
          const heights = yield* loaded.page.use(async (ui) => {
            await expect(
              ui
                .getByRole("article", { name: "Events per day" })
                .locator(".recharts-surface"),
            ).toBeVisible();
            await expect(
              ui.getByRole("article", { name: "Open errors" }),
            ).toContainText("No open errors");
            return tileHeights(ui);
          });
          const failed = yield* openBoard(null);
          yield* failed.page.use(async (ui) => {
            await ui.route(PANEL_DATA, async (route) =>
              route.fulfill({ status: 503, json: BUSY }),
            );
            await ui.goto(failed.home);
            await expect(
              ui.getByRole("button", { name: "Try again" }),
            ).toHaveCount(DEFAULT_TILES.length);
            const now = await tileHeights(ui);
            expect(
              now.map(
                (height, at) => Math.abs(height - (heights[at] ?? 0)) <= 1,
              ),
            ).toEqual(now.map(() => true));
          });
        }),
      );

      it.effect(
        "starts the dashboard switcher's name on the panels' edge, with no border at rest",
        () =>
          Effect.gen(function* run() {
            const { page, home } = yield* openBoard(null);
            yield* page.goto(home);
            yield* page.use(async (ui) => {
              const switcher = ui.getByRole("button", {
                name: "Dashboard",
              });
              await expect(switcher).toBeVisible();
              await ui.mouse.move(1, 1);
              const tile = await ui
                .getByRole("article", { name: "Events per day" })
                .boundingBox();
              expect(
                Math.abs((await textLeft(switcher)) - (tile?.x ?? 0)),
              ).toBeLessThanOrEqual(1);
              await expect(switcher).toHaveCSS("border-top-width", "0px");
              await expect(switcher).toHaveCSS("box-shadow", "none");
            });
          }),
      );

      it.effect("marks the charts already on the dashboard in Add chart", () =>
        Effect.gen(function* run() {
          const { page, home } = yield* openBoard(null);
          yield* page.goto(home);
          yield* page.use(async (ui) => {
            await ui.getByRole("button", { name: "Add chart" }).click();
            const dialog = ui.getByRole("dialog", { name: "Add a chart" });
            const charts = dialog.getByRole("list", { name: "Charts" });
            await Promise.all(
              DEFAULT_TILES.map(async (name) => {
                const chart = charts.getByRole("button", {
                  name: new RegExp(`^${name}`, "u"),
                });
                await expect(chart).toContainText("Added");
                const title = await chart
                  .getByText(name, { exact: true })
                  .boundingBox();
                const box = await chart.boundingBox();
                expect(title?.width ?? 0).toBeGreaterThan(name.length * 4);
                expect(box?.height ?? Number.POSITIVE_INFINITY).toBeLessThan(
                  (box?.width ?? 0) / 2,
                );
              }),
            );
            await expect(
              charts.getByRole("button", { name: /^Unique users/u }),
            ).not.toContainText("Added");
            await expect(dialog).not.toContainText(/rename/u);
          });
        }),
      );

      it.effect("shows an unknown dashboard's message inside a panel", () =>
        Effect.gen(function* run() {
          const { page, home } = yield* openBoard(999_999_999);
          yield* page.goto(home);
          yield* page.use(async (ui) => {
            const heading = ui.getByRole("heading", {
              name: "Dashboard unavailable",
            });
            await expect(heading).toBeVisible();
            await expect(
              ui.getByRole("main").locator("section", { has: heading }),
            ).toHaveCount(1);
          });
        }),
      );
    },
  );

  test.layer(
    Layer.provideMerge(
      Layer.effect(
        Browser,
        Effect.gen(function* launch() {
          const playwright = yield* Playwright.Playwright;
          return { browser: yield* playwright.launchScoped(chromium) };
        }),
      ).pipe(Layer.provide(Playwright.layer)),
      e2eProject("e2e-dashboard-first-run"),
    ),
  )((it) => {
    it.effect(
      "leads a new project with the install command and the snippet, then one waiting line",
      () =>
        Effect.gen(function* run() {
          const { browser } = yield* Browser;
          const project = yield* E2EProject;
          const page = yield* Effect.acquireRelease(
            browser.newPage({ permissions: ["local-network-access"] }),
            (opened) => Effect.ignore(opened.close),
          );
          yield* page.goto(`${OPENHAWK_URL}/project/${project.id}`);
          yield* page.use(async (ui) => {
            const main = ui.getByRole("main");
            await expect(
              main.getByRole("heading", {
                name: "Do you already have a PostHog project token?",
              }),
            ).toBeVisible();
            const install = main.getByText("npm install posthog-js");
            const snippet = main.getByText(`posthog.init("${project.token}"`);
            const waiting = main.getByText(/^Waiting for events/u);
            await expect(waiting).toHaveCount(1);
            expect(await top(install)).toBeLessThan(await top(snippet));
            expect(await top(snippet)).toBeLessThan(await top(waiting));
          });
        }),
    );
  });
});
