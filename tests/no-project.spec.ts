import { Effect, Layer } from "effect";
import { chromium, Playwright } from "effect-playwright";
import { expect, test } from "effect-playwright/test";

import { E2EProject, e2eProject, newPage, OPENHAWK_URL } from "./openhawk.ts";

const browser = Layer.effect(
  Playwright.Browser,
  Effect.flatMap(Playwright.Playwright, (playwright) =>
    playwright.launchScoped(chromium),
  ),
).pipe(Layer.provide(Playwright.layer));

const userAt = (level: number) => ({
  uuid: "someone",
  distinct_id: "someone",
  email: "someone@example.com",
  first_name: "",
  last_name: "",
  team: null,
  organization: {
    id: "org",
    name: "Acme",
    membership_level: level,
    teams: [],
    projects: [],
  },
  organizations: [],
});

const homeAt = (level: number) =>
  Effect.gen(function* open() {
    const page = yield* newPage;
    yield* page.use(async (ui) => {
      await ui.route(/\/api\/projects\/?(?:\?.*)?$/u, async (route) =>
        route.request().method() === "GET"
          ? route.fulfill({
              json: { count: 0, next: null, previous: null, results: [] },
            })
          : route.continue(),
      );
      await ui.route(/\/api\/users\/@me\/?$/u, async (route) =>
        route.fulfill({ json: userAt(level) }),
      );
      await ui.goto(`${OPENHAWK_URL}/`);
      await expect(
        ui.getByRole("heading", { name: "No project yet" }),
      ).toBeVisible();
    });
    return page;
  });

test.describe(() => {
  test.layer(Layer.provideMerge(browser, e2eProject("e2e-no-project")))(
    (it) => {
      it.effect("tells a member to ask an admin for the first project", () =>
        Effect.gen(function* run() {
          const page = yield* homeAt(1);
          yield* page.use(async (ui) => {
            await expect(
              ui.getByText("An admin can create one to start capturing."),
            ).toBeVisible();
            await expect(
              ui.getByRole("button", { name: "Create project" }),
            ).toHaveCount(0);
          });
        }),
      );

      it.effect("lets an admin create a project and opens it", () =>
        Effect.gen(function* run() {
          const project = yield* E2EProject;
          const page = yield* homeAt(8);
          yield* page.use(async (ui) => {
            let checks = 0;
            ui.on("request", (request) => {
              if (/\/api\/projects\/\d+\/?$/u.test(request.url())) {
                checks += 1;
              }
            });
            await ui.getByRole("button", { name: "Create project" }).click();
            await expect(ui).toHaveURL(/\/project\/\d+$/u);
            await expect(ui).not.toHaveURL(new RegExp(`/${project.id}$`, "u"));
            await expect(
              ui.getByRole("heading", {
                name: "Do you already have a PostHog project token?",
              }),
            ).toBeVisible();
            await expect.poll(() => checks).toBeGreaterThan(2);
          });
        }),
      );
    },
  );
});
