import type { Page } from "@playwright/test";
import { Effect, Layer } from "effect";
import { expect, test } from "effect-playwright/test";

import { LOADING } from "./loading.ts";
import {
  collectGarbage,
  marks,
  MARKS,
  OTHER_DASHBOARD,
  OTHER_PROJECT,
  openApp,
  sawLoading,
  Seeded,
  seeded,
  userId,
  warmClick,
  watchLoading,
} from "./navigation-support.ts";
import { e2eProject, OPENHAWK_URL } from "./openhawk.ts";

const PERSON_LIST = /\/api\/projects\/\d+\/persons\/?(?<query>\?.*)?$/u;

const settings = (ui: Page) => ui.getByRole("heading", { name: "Settings" });

const heading = (ui: Page, name: string) =>
  ui.getByRole("heading", { name, exact: true });

test.describe(() => {
  test.layer(
    Layer.provideMerge(
      seeded,
      e2eProject("e2e-navigation", { recording: true }),
    ),
  )((it) => {
    for (const link of ["Dashboard", "People", "Recordings", "Errors"]) {
      it.effect(
        `shows ${link} from data loaded on hover, with no request after the click`,
        () =>
          Effect.gen(function* run() {
            const { page, network } = yield* openApp("/settings");
            yield* page.use(async (ui) => {
              await expect(settings(ui)).toBeVisible();
              await warmClick(
                ui,
                network,
                ui
                  .getByRole("navigation", { name: "Main navigation" })
                  .getByRole("link", { name: link, exact: true }),
                ui
                  .locator(".o-content")
                  .getByRole("table")
                  .or(ui.getByTestId("panel"))
                  .first(),
              );
              await expect(settings(ui)).toHaveCount(0);
            });
          }),
      );
    }

    it.effect("opens a person from a hovered row with their activity", () =>
      Effect.gen(function* run() {
        const { page, network } = yield* openApp(`/people?q=${userId(1)}`);
        yield* page.use(async (ui) => {
          const row = ui
            .getByRole("table", { name: "People" })
            .getByRole("link", { name: new RegExp(userId(1), "u") });
          await warmClick(
            ui,
            network,
            row,
            ui.getByRole("table", { name: "Events" }).getByRole("row").nth(1),
          );
          await ui
            .getByRole("navigation", { name: "Person" })
            .getByRole("link", { name: "Recordings" })
            .press("Enter");
          await expect(
            ui.getByRole("table", { name: "Recordings" }),
          ).toBeVisible();
        });
      }),
    );

    it.effect("opens an issue from a hovered row with its events", () =>
      Effect.gen(function* run() {
        const { page, network } = yield* openApp("/errors");
        yield* page.use(async (ui) => {
          await warmClick(
            ui,
            network,
            ui
              .getByRole("table", { name: "Issues" })
              .getByRole("link", { name: /Navigation e2e/u }),
            ui.getByTestId("stack-trace"),
          );
          await expect(
            ui.getByRole("table", { name: "Events" }).getByRole("row").nth(1),
          ).toBeVisible();
        });
      }),
    );

    it.effect("opens a recording from a hovered row with its replay", () =>
      Effect.gen(function* run() {
        const { page, network } = yield* openApp("/recordings");
        yield* page.use(async (ui) => {
          await warmClick(
            ui,
            network,
            ui
              .getByRole("table", { name: "Recordings" })
              .getByRole("link")
              .first(),
            ui.getByTestId("recording-player"),
          );
        });
      }),
    );

    it.effect("drills from a hovered chart body", () =>
      Effect.gen(function* run() {
        const { page, network, base } = yield* openApp("");
        yield* page.use(async (ui) => {
          const errors = ui.getByRole("article", { name: "Open errors" });
          await expect(errors).toContainText("TypeError");
          await warmClick(
            ui,
            network,
            errors.getByTestId("panel-body"),
            ui.getByRole("table", { name: "Issues" }),
          );
          await expect(ui).toHaveURL(`${base}/errors?range=30`);
        });
      }),
    );

    it.effect("switches to another project from a hovered option", () =>
      Effect.gen(function* run() {
        const { other } = yield* Seeded;
        const { page, network } = yield* openApp("/settings");
        yield* page.use(async (ui) => {
          await expect(settings(ui)).toBeVisible();
          await ui.getByRole("combobox", { name: "Project" }).click();
          await warmClick(
            ui,
            network,
            ui.getByRole("option", { name: OTHER_PROJECT, exact: true }),
            heading(ui, "Do you already have a PostHog project token?"),
          );
          await expect(ui).toHaveURL(`${OPENHAWK_URL}/project/${other}`);
        });
      }),
    );

    it.effect("switches to another dashboard from a hovered option", () =>
      Effect.gen(function* run() {
        const { page, network } = yield* openApp("");
        yield* page.use(async (ui) => {
          await ui
            .getByRole("button", { name: "Dashboard", exact: true })
            .click();
          await warmClick(
            ui,
            network,
            ui.getByRole("menuitemradio", { name: OTHER_DASHBOARD }),
            ui.getByRole("heading", { name: "No charts" }),
          );
          await expect(
            ui.getByRole("heading", { name: OTHER_DASHBOARD }),
          ).toBeVisible();
        });
      }),
    );

    it.effect("opens the default dashboard from a hovered link", () =>
      Effect.gen(function* run() {
        const { page, network } = yield* openApp("?dashboard=999999");
        yield* page.use(async (ui) => {
          await warmClick(
            ui,
            network,
            ui.getByRole("link", { name: "Open default dashboard" }),
            ui.getByTestId("panel").first(),
          );
        });
      }),
    );

    it.effect("filters issues from a hovered status option", () =>
      Effect.gen(function* run() {
        const { page, network, base } = yield* openApp("/errors");
        yield* page.use(async (ui) => {
          await expect(
            ui.getByRole("table", { name: "Issues" }).getByRole("link"),
          ).toHaveCount(1);
          await warmClick(
            ui,
            network,
            ui
              .getByRole("radiogroup", { name: "Status" })
              .getByRole("radio", { name: "Resolved" }),
            ui.getByText("No resolved issues"),
          );
          await expect(ui).toHaveURL(`${base}/errors?status=resolved`);
        });
      }),
    );

    it.effect("shows the next page from a hovered page link", () =>
      Effect.gen(function* run() {
        const { page, network, base } = yield* openApp("/people");
        yield* page.use(async (ui) => {
          const people = ui.getByRole("table", { name: "People" });
          await expect(people.getByRole("link")).toHaveCount(25);
          await warmClick(
            ui,
            network,
            ui.getByRole("link", { name: "Next page" }),
            ui.getByText("26–30"),
          );
          await expect(ui).toHaveURL(`${base}/people?page=2`);
        });
      }),
    );

    it.effect("shows another page size from a hovered option", () =>
      Effect.gen(function* run() {
        const { page, network } = yield* openApp("/people");
        yield* page.use(async (ui) => {
          await ui.getByRole("combobox", { name: "Rows per page" }).click();
          await warmClick(
            ui,
            network,
            ui.getByRole("option", { name: "50", exact: true }),
            ui.getByText("1–30"),
          );
        });
      }),
    );

    it.effect("goes back to a page from data it kept", () =>
      Effect.gen(function* run() {
        const { page, network } = yield* openApp("/people");
        yield* page.use(async (ui) => {
          await expect(
            ui.getByRole("table", { name: "People" }).getByRole("link"),
          ).toHaveCount(25);
          await ui.getByRole("link", { name: "Settings", exact: true }).click();
          await expect(settings(ui)).toBeVisible();
          await network.quiet();
          await collectGarbage(ui);
          await watchLoading(ui);
          const back = network.sent.length;
          await ui.goBack();
          await expect(
            ui.getByRole("table", { name: "People" }).getByRole("link"),
          ).toHaveCount(25);
          await network.quiet();
          expect(network.since(back)).toEqual([]);
          expect(await sawLoading(ui)).toBe(false);
        });
      }),
    );

    it.effect(
      "replaces the old page with the destination's loading UI while its data is on the way",
      () =>
        Effect.gen(function* run() {
          const { page, network } = yield* openApp("/settings");
          yield* page.use(async (ui) => {
            await expect(settings(ui)).toBeVisible();
            await network.quiet();
            const held = Promise.withResolvers<void>();
            await ui.route(PERSON_LIST, async (route) => {
              await held.promise;
              await route.continue();
            });
            const link = ui
              .getByRole("navigation", { name: "Main navigation" })
              .getByRole("link", { name: "People" });
            const before = network.sent.length;
            await link.hover();
            await expect
              .poll(() => network.since(before), { timeout: 5000 })
              .toContainEqual(expect.stringMatching(/\/persons/u));
            const preloaded = network.since(before).length;
            await ui.evaluate((key) => {
              const seen: string[] = [];
              Reflect.set(window, key, seen);
              let clicked = Number.POSITIVE_INFINITY;
              document.addEventListener(
                "click",
                () => {
                  clicked = performance.now();
                },
                { capture: true, once: true },
              );
              new MutationObserver((_records, observer) => {
                const old = [...document.querySelectorAll("h1")].some(
                  (each) =>
                    each.textContent === "Settings" && each.checkVisibility(),
                );
                if (!old) {
                  seen.push(String(performance.now() - clicked));
                  observer.disconnect();
                }
              }).observe(document, {
                subtree: true,
                childList: true,
                attributes: true,
              });
            }, MARKS);
            await link.click();
            await expect(heading(ui, "People")).toBeVisible();
            await expect(ui.locator(LOADING).first()).toBeVisible();
            await expect(settings(ui)).toHaveCount(0);
            const [gone] = await marks(ui);
            expect(gone).toBeDefined();
            expect(Number(gone)).toBeGreaterThanOrEqual(0);
            expect(Number(gone)).toBeLessThan(150);
            expect(network.since(before)).toHaveLength(preloaded);
            held.resolve();
            await expect(
              ui.getByRole("table", { name: "People" }).getByRole("link"),
            ).toHaveCount(25);
          });
        }),
    );

    it.effect(
      "keeps the search box focused and drops the old rows while a new search loads",
      () =>
        Effect.gen(function* run() {
          const { page } = yield* openApp("/people");
          yield* page.use(async (ui) => {
            const people = ui.getByRole("table", { name: "People" });
            await expect(people.getByRole("link")).toHaveCount(25);
            const held = Promise.withResolvers<void>();
            await ui.route(PERSON_LIST, async (route) => {
              await held.promise;
              await route.continue();
            });
            const search = ui.getByLabel(
              "Search by email, name or distinct ID",
            );
            await search.fill(userId(7));
            await ui.waitForURL(new RegExp(`q=${userId(7)}`, "u"));
            await expect(people.getByRole("link")).toHaveCount(0);
            await expect(people).toHaveAttribute("aria-busy", "true");
            await expect(search).toHaveValue(userId(7));
            await expect(search).toBeFocused();
            held.resolve();
            await expect(people.getByRole("link")).toHaveCount(1);
            await expect(search).toBeFocused();
          });
        }),
    );
  });
});
