import { randomBytes } from "node:crypto";

import { Context, Effect, Layer, Schema } from "effect";
import { chromium, Playwright } from "effect-playwright";
import { expect, test } from "effect-playwright/test";

import { Projects } from "../src/projects/projects.ts";
import { projectChanges } from "../src/server/api/project-update.ts";
import { markFirstEvent, portableSql } from "./database.ts";
import {
  apiJson,
  catalogReads,
  lakeRows,
  E2EProject,
  e2eProject,
  OPENHAWK_URL,
  newPage,
  poll,
} from "./openhawk.ts";

class Browser extends Context.Service<
  Browser,
  { readonly browser: Playwright.Browser }
>()("openhawk/tests/first-run/Browser") {}

const launched = Layer.effect(
  Browser,
  Effect.gen(function* launch() {
    const playwright = yield* Playwright.Playwright;
    return { browser: yield* playwright.launchScoped(chromium) };
  }),
).pipe(Layer.provide(Playwright.layer));

const Project = Schema.Struct({ ingested_event: Schema.Boolean });

const Issues = Schema.Struct({
  results: Schema.Array(Schema.Struct({ name: Schema.String })),
});

const NO_EVENTS = "Do you already have a PostHog project token?";
const NO_ERRORS = "No errors yet";
const FIRST_EVENT = "First event received.";
const BEFORE_FIRST_EVENT = [
  { page: "People", shows: "People who use your app show up here." },
  {
    page: "Recordings",
    shows: "Recordings of people using your app show up here.",
  },
  { page: "Errors", shows: "Errors your app throws show up here." },
];
const SHOWS_UP_MS = 10_000;
const WAIT_WINDOW_MS = 7000;
const FLIPS_WITHIN_MS = 5000;
const ACTION_TIMEOUT_MS = 15_000;
const NAVIGATION_TIMEOUT_MS = 30_000;
const PROJECT_PATH = /\/api\/projects\/\d+\/?$/u;

const capture = (
  token: string,
  event: string,
  properties: Readonly<Record<string, unknown>> = {},
) =>
  Effect.promise(async () => {
    const response = await fetch(`${OPENHAWK_URL}/e/`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        event,
        properties: { ...properties, token, distinct_id: "first-run-user" },
      }),
    });
    return { status: response.status, body: await response.text() };
  });

const openPage = Effect.gen(function* open() {
  const { browser } = yield* Browser;
  const project = yield* E2EProject;
  const page = yield* newPage.pipe(
    Effect.provideService(Playwright.Browser, browser),
  );
  yield* page.use(async (ui) => {
    ui.setDefaultTimeout(ACTION_TIMEOUT_MS);
    ui.setDefaultNavigationTimeout(NAVIGATION_TIMEOUT_MS);
  });
  return { page, project, home: `${OPENHAWK_URL}/project/${project.id}` };
});

test.describe(() => {
  test.layer(Layer.provideMerge(launched, e2eProject("e2e-first-run")))(
    (it) => {
      it.effect(
        "shows setup status until events arrive and sends a test error",
        () =>
          Effect.gen(function* run() {
            const { browser } = yield* Browser;
            const project = yield* E2EProject;
            const page = yield* newPage.pipe(
              Effect.provideService(Playwright.Browser, browser),
            );
            const home = `${OPENHAWK_URL}/project/${project.id}`;
            yield* page.goto(home);
            yield* page.use(async (ui) => {
              await expect(
                ui.getByRole("heading", { name: NO_EVENTS }),
              ).toBeVisible();
              await expect(ui.getByRole("main")).toContainText(project.token);
              await expect(ui.getByRole("switch")).toHaveCount(0);
              await expect(
                ui.getByRole("button", { name: "Add chart" }),
              ).toHaveCount(0);
              await expect(ui.getByText("Waiting for events")).toBeVisible();
            });

            expect((yield* capture(project.token, "$pageview")).status).toBe(
              200,
            );
            yield* poll(apiJson("/", Project), (seen) => {
              expect(seen.ingested_event).toBe(true);
            });
            yield* page.reload();
            yield* page.use(async (ui) => {
              await expect(
                ui.getByRole("heading", { name: NO_EVENTS }),
              ).toHaveCount(0);
            });
            yield* page.goto(`${home}/errors`);
            yield* page.use(async (ui) => {
              await expect(
                ui.getByRole("heading", { name: NO_ERRORS }),
              ).toBeVisible();
              await ui.getByRole("button", { name: "Send test error" }).click();
              await expect(
                ui.getByText("The test error arrived as OpenHawkTestError."),
              ).toBeVisible({ timeout: SHOWS_UP_MS });
              await expect(
                ui
                  .getByRole("table", { name: "Issues" })
                  .getByRole("link", { name: /OpenHawkTestError/u }),
              ).toBeVisible({ timeout: SHOWS_UP_MS });
              await expect(
                ui.getByRole("heading", { name: NO_ERRORS }),
              ).toHaveCount(0);
            });
            yield* poll(
              apiJson("/error_tracking/issues/", Issues),
              (issues) => {
                expect(issues.results.map(({ name }) => name)).toEqual([
                  "OpenHawkTestError",
                ]);
              },
            );
          }),
      );
    },
  );

  test.layer(Layer.provideMerge(launched, e2eProject("e2e-first-run-pages")))(
    (it) => {
      it.effect(
        "People, Recordings and Errors lead to the Dashboard until the first event, then show their own messages",
        () =>
          Effect.gen(function* run() {
            const { page, project, home } = yield* openPage;
            for (const { page: name, shows } of BEFORE_FIRST_EVENT) {
              yield* page.use(async (ui) => {
                const main = ui.getByRole("main");
                await ui.goto(`${home}/${name.toLowerCase()}`);
                await expect(
                  main.getByRole("heading", { level: 1, name }),
                ).toBeVisible();
                await expect(main.getByText(shows)).toBeVisible();
                await expect(main.getByRole("search")).toHaveCount(0);
                await expect(main.getByRole("table")).toHaveCount(0);
                await expect(main).not.toContainText(project.token);
                await expect(
                  main.getByRole("switch", { name: "Session recording" }),
                ).toHaveCount(name === "Recordings" ? 1 : 0);
                await main.getByRole("link", { name: "Finish setup" }).click();
                await expect(ui).toHaveURL(home);
                await expect(
                  main.getByRole("heading", { name: NO_EVENTS }),
                ).toBeVisible();
              });
            }
            expect(
              (yield* capture(project.token, "$pageview", {
                $process_person_profile: false,
              })).status,
            ).toBe(200);
            yield* page.use(async (ui) => {
              const open = async (name: string) => {
                await ui
                  .getByRole("navigation")
                  .getByRole("link", { name, exact: true })
                  .click();
              };
              await expect(ui.getByText(FIRST_EVENT)).toBeVisible({
                timeout: SHOWS_UP_MS,
              });
              await expect(
                ui.getByRole("button", { name: "Add chart" }),
              ).toBeVisible();
              await open("People");
              await expect(
                ui.getByRole("heading", { name: "No people yet" }),
              ).toBeVisible();
              await open("Recordings");
              await expect(
                ui.getByRole("heading", {
                  name: "Session recording is off for this project",
                }),
              ).toBeVisible();
              await open("Errors");
              await expect(
                ui.getByRole("heading", { name: NO_ERRORS }),
              ).toBeVisible();
              await expect(
                ui.getByRole("link", { name: "Finish setup" }),
              ).toHaveCount(0);
              await ui.goto(home);
              await expect(
                ui.getByRole("button", { name: "Add chart" }),
              ).toBeVisible();
              await expect(ui.getByText(FIRST_EVENT)).toHaveCount(0);
            });
          }),
      );
    },
  );

  test.layer(Layer.provideMerge(launched, e2eProject("e2e-first-run-off")))(
    (it) => {
      it.effect(
        "turns recording on before the first event and shows capture the project turned off as Off",
        () =>
          Effect.gen(function* run() {
            const { page, project, home } = yield* openPage;
            yield* (yield* Projects).update(
              project.id,
              projectChanges({
                session_recording_opt_in: false,
                autocapture_exceptions_opt_in: false,
              }),
            );
            yield* page.goto(`${home}/recordings`);
            yield* page.use(async (ui) => {
              const recording = ui.getByRole("switch", {
                name: "Session recording",
              });
              await ui.waitForLoadState("networkidle");
              await expect(recording).not.toBeChecked();
              await recording.click();
              await expect(recording).toBeChecked();
              await expect(recording).toBeEnabled();
              await ui.reload();
              await expect(recording).toBeChecked();
            });
            yield* markFirstEvent(project.id);
            yield* page.goto(`${home}/errors`);
            yield* page.use(async (ui) => {
              await expect(ui.getByRole("main")).toContainText(
                "Exception autocapture is off",
              );
            });
          }),
      );
    },
  );

  test.layer(Layer.provideMerge(launched, e2eProject("e2e-first-run-rotated")))(
    (it) => {
      it.effect(
        "sends the test error with the project's current token after it changed in another tab",
        () =>
          Effect.gen(function* run() {
            const { page, project, home } = yield* openPage;
            yield* markFirstEvent(project.id);
            yield* page.goto(`${home}/errors`);
            yield* page.use(async (ui) => {
              await expect(
                ui.getByRole("heading", { name: NO_ERRORS }),
              ).toBeVisible();
            });
            const rotated = `phc_${randomBytes(12).toString("hex")}`;
            yield* (yield* Projects).update(
              project.id,
              projectChanges({ api_token: rotated }),
            );
            yield* page.use(async (ui) => {
              await ui.getByRole("button", { name: "Send test error" }).click();
              await expect(
                ui.getByText("The test error arrived as OpenHawkTestError."),
              ).toBeVisible({ timeout: SHOWS_UP_MS });
            });
          }),
      );
    },
  );

  test.layer(Layer.provideMerge(launched, e2eProject("e2e-first-run-history")))(
    (it) => {
      it.effect(
        "treats a project whose first event arrived earlier as capturing",
        () =>
          Effect.gen(function* run() {
            const { page, project, home } = yield* openPage;
            yield* markFirstEvent(project.id);
            yield* page.goto(home);
            yield* page.use(async (ui) => {
              await expect(
                ui.getByRole("heading", { name: "Dashboard" }),
              ).toBeVisible();
              await expect(
                ui.getByRole("heading", { name: NO_EVENTS }),
              ).toHaveCount(0);
            });
          }),
      );
    },
  );

  test.layer(Layer.provideMerge(launched, e2eProject("e2e-first-run-kept")))(
    (it) => {
      it.effect(
        "still shows events as received after the project's events expire",
        () =>
          Effect.gen(function* run() {
            const { page, project, home } = yield* openPage;
            expect((yield* capture(project.token, "$pageview")).status).toBe(
              200,
            );
            yield* poll(lakeRows("select uuid from events"), (events) => {
              expect(events).toHaveLength(1);
            });
            yield* portableSql(`insert into basin_retention(project_id, expired_before) values (${project.id}, '${new Date().toISOString()}')
              on conflict(project_id) do update set expired_before=excluded.expired_before`);
            expect(yield* lakeRows("select uuid from events")).toEqual([]);
            yield* page.goto(home);
            yield* page.use(async (ui) => {
              await expect(
                ui.getByRole("heading", { name: "Dashboard" }),
              ).toBeVisible();
              await expect(
                ui.getByRole("heading", { name: NO_EVENTS }),
              ).toHaveCount(0);
            });
          }),
      );
    },
  );
});

test.describe(() => {
  test.layer(Layer.provideMerge(launched, e2eProject("e2e-first-run-poll")))(
    (it) => {
      it.effect(
        "shows the first event within seconds without a reload, then stops checking",
        () =>
          Effect.gen(function* run() {
            const { page, project, home } = yield* openPage;
            const reads = yield* catalogReads;
            let checks = 0;
            yield* page.use(async (ui) => {
              ui.on("request", (request) => {
                if (PROJECT_PATH.test(request.url())) {
                  checks += 1;
                }
              });
              await ui.goto(home);
              await expect(ui.getByText("Waiting for events")).toBeVisible();
              await expect.poll(() => checks).toBeGreaterThan(0);
            });
            yield* Effect.sleep(WAIT_WINDOW_MS);
            expect(checks).toBeGreaterThanOrEqual(3);
            yield* poll(catalogReads, (now) => {
              expect(now, "the page woke the fold").toBeGreaterThan(reads);
            }).pipe(Effect.retry({ times: 1 }));
            expect((yield* capture(project.token, "$pageview")).status).toBe(
              200,
            );
            yield* page.use(async (ui) => {
              await expect(
                ui.getByRole("heading", { name: NO_EVENTS }),
              ).toHaveCount(0, { timeout: FLIPS_WITHIN_MS });
              await expect(
                ui.getByRole("button", { name: "Add chart" }),
              ).toBeVisible();
              await ui.waitForLoadState("networkidle");
            });
            const flipped = checks;
            yield* Effect.sleep(WAIT_WINDOW_MS);
            expect(checks).toBe(flipped);
          }),
      );
    },
  );
});
