import type { Page } from "@playwright/test";
import { Effect, Layer, Schema } from "effect";
import { chromium, Playwright } from "effect-playwright";
import { expect, test } from "effect-playwright/test";

import { Projects } from "../src/projects/projects.ts";
import { projectChanges } from "../src/server/api/project-update.ts";
import {
  apiJson,
  E2EProject,
  e2eProject,
  newPage,
  OPENHAWK_URL,
} from "./openhawk.ts";

const WARNING =
  "Apps still sending the current token will stop being recorded.";

const POLLED_TWICE_MS = 7000;

const Token = Schema.Struct({ api_token: Schema.String });

const browser = Layer.effect(
  Playwright.Browser,
  Effect.gen(function* launch() {
    const playwright = yield* Playwright.Playwright;
    return yield* playwright.launchScoped(chromium);
  }),
).pipe(Layer.provide(Playwright.layer));

const openSetup = Effect.gen(function* open() {
  const { id } = yield* E2EProject;
  const page = yield* newPage;
  yield* page.use(async (ui) => {
    await ui
      .context()
      .grantPermissions([
        "clipboard-read",
        "clipboard-write",
        "local-network-access",
      ]);
    await ui.goto(`${OPENHAWK_URL}/project/${id}`);
  });
  return page;
});

const choice = (ui: Page, name: string) => ui.getByRole("radio", { name });

const chooseYes = async (ui: Page) => {
  await expect(async () => {
    await choice(ui, "Yes, keep using it").click();
    await expect(choice(ui, "Yes, keep using it")).toBeChecked({
      timeout: 1000,
    });
  }).toPass();
};

const tokenField = (ui: Page) =>
  ui.getByRole("textbox", { name: "Project token" });

const change = (ui: Page) => ui.getByRole("region", { name: "Line to change" });

const copied = (ui: Page) => ui.evaluate(() => navigator.clipboard.readText());

test.describe(() => {
  test.layer(Layer.provideMerge(browser, e2eProject("e2e-first-run-new")))(
    (it) => {
      it.effect("the code for a new user copies as plain text", () =>
        Effect.gen(function* run() {
          const { token } = yield* E2EProject;
          const page = yield* openSetup;
          yield* page.use(async (ui) => {
            await expect(choice(ui, "No, I'm new")).toBeChecked();
            await expect(
              ui.getByRole("button", { name: "Use existing token…" }),
            ).toHaveCount(0);
            await expect(async () => {
              await ui.getByRole("button", { name: "Copy snippet" }).click();
              await expect(ui.getByText("Copied the snippet.")).toBeVisible({
                timeout: 1000,
              });
            }).toPass();
            expect(await copied(ui)).toBe(`import posthog from "posthog-js";

posthog.init("${token}", {
  api_host: "${OPENHAWK_URL}",
  defaults: "2025-11-30",
});`);
          });
        }),
      );
    },
  );

  test.layer(Layer.provideMerge(browser, e2eProject("e2e-first-run-token")))(
    (it) => {
      it.effect(
        "keeps a PostHog token, shows the line to change and remembers the choice",
        () =>
          Effect.gen(function* run() {
            const { id, token: generated } = yield* E2EProject;
            const token = `phc_from_posthog_${id}`;
            const replacement = `${token}_2`;
            const page = yield* openSetup;
            yield* page.use(async (ui) => {
              await chooseYes(ui);
              await expect(
                ui.getByText("Save your token first."),
              ).toBeVisible();
              await expect(ui.getByText("Waiting for events")).toHaveCount(0);
              await expect(ui.getByRole("main")).not.toContainText(generated);
              const forwarding = ui.getByRole("button", {
                name: "Keep sending events to PostHog too (optional)",
              });
              const command = ui.getByRole("region", {
                name: "Forwarding command",
              });
              await expect(forwarding).toHaveAttribute(
                "aria-expanded",
                "false",
              );
              await expect(command).toHaveCount(0);
              await forwarding.click();
              await expect(command).toHaveText(
                "everyapp secret set FORWARD_TO --app openhawk",
              );
              await forwarding.press("Enter");
              await expect(command).toHaveCount(0);

              await expect(
                ui.getByRole("link", { name: "Read the guide first" }),
              ).toHaveAttribute(
                "href",
                /how-to-incrementally-migrate\.md#things-to-know$/u,
              );
              await expect(ui.getByRole("main")).toContainText(
                /Some PostHog features and privacy settings don't carry over\. Read the guide first\s*Search your code for api_host/u,
              );

              await expect(ui.getByText(WARNING)).toHaveCount(0);
              await tokenField(ui).fill("phx_secret");
              await expect(
                ui.getByRole("button", { name: "Save token" }),
              ).toBeDisabled();
              await expect(ui.getByRole("alert")).toContainText(
                "This is a secret API key, not a project token.",
              );
              await expect(tokenField(ui)).toHaveAccessibleDescription(
                /^This is a secret API key/u,
              );
              await expect(
                ui.getByText("Save your token first."),
              ).toBeVisible();

              await tokenField(ui).fill(` ${token} `);
              await expect(ui.getByRole("alert")).toHaveCount(0);
              await expect(tokenField(ui)).toHaveAccessibleDescription(WARNING);
              await ui.getByRole("button", { name: "Save token" }).click();
              await expect(
                ui.getByRole("button", { name: "Saved" }),
              ).toBeDisabled();
              await expect(tokenField(ui)).toHaveValue(token);
              await expect(ui.getByText("Waiting for events")).toBeVisible();

              await expect(change(ui)).toContainText(
                `posthog.init("${token}", {`,
              );
              await expect(change(ui)).toContainText(
                '- api_host: "https://us.i.posthog.com",',
              );
              await expect(change(ui)).toContainText(
                `+ api_host: "${OPENHAWK_URL}",`,
              );
              await ui.getByRole("button", { name: "Copy new line" }).click();
              await expect(ui.getByText("Copied the new line.")).toBeVisible();
              expect(await copied(ui)).toBe(`api_host: "${OPENHAWK_URL}",`);

              await ui.reload();
              await expect(choice(ui, "Yes, keep using it")).toBeChecked();
              await expect(tokenField(ui)).toHaveValue(token);
              await expect(
                ui.getByRole("button", { name: "Saved" }),
              ).toBeDisabled();
              await expect(ui.getByText(WARNING)).toHaveCount(0);

              await tokenField(ui).fill("phx_secret");
              await expect(ui.getByRole("alert")).toBeVisible();
              await expect(ui.getByText(WARNING)).toHaveCount(0);
              await tokenField(ui).fill("phc_not valid");
              await expect(ui.getByRole("alert")).toHaveCount(0);
              await ui.getByRole("button", { name: "Save token" }).click();
              await expect(ui.getByRole("alert")).toContainText(
                "A project token has only letters, digits, hyphens and underscores.",
              );
              await tokenField(ui).fill(token);
              await expect(
                ui.getByRole("button", { name: "Saved" }),
              ).toBeDisabled();
              await expect(ui.getByRole("alert")).toHaveCount(0);

              await tokenField(ui).fill(replacement);
              await expect(tokenField(ui)).toHaveAccessibleDescription(WARNING);
              await ui.getByRole("button", { name: "Save token" }).click();
              await expect(
                ui.getByRole("button", { name: "Saved" }),
              ).toBeDisabled();
              await expect(ui.getByText(WARNING)).toHaveCount(0);
              await expect(change(ui)).toContainText(`"${replacement}"`);
            });
            expect(yield* apiJson("/", Token)).toEqual({
              api_token: replacement,
            });
          }),
      );
    },
  );

  test.layer(Layer.provideMerge(browser, e2eProject("e2e-first-run-raced")))(
    (it) => {
      it.effect(
        "keeps the replacement being typed when the token changes elsewhere",
        () =>
          Effect.gen(function* run() {
            const { id } = yield* E2EProject;
            const page = yield* openSetup;
            yield* page.use(async (ui) => {
              await chooseYes(ui);
              await tokenField(ui).fill(`phc_first_${id}`);
              await ui.getByRole("button", { name: "Save token" }).click();
              await expect(
                ui.getByRole("button", { name: "Saved" }),
              ).toBeVisible();
              await ui.reload();
              await expect(tokenField(ui)).toHaveValue(`phc_first_${id}`);
              await tokenField(ui).fill(`phc_typed_${id}`);
              await expect(ui.getByText(WARNING)).toBeVisible();
            });
            yield* (yield* Projects).update(
              id,
              projectChanges({ api_token: `phc_elsewhere_${id}` }),
            );
            yield* page.use(async (ui) => {
              await expect(ui.getByText("Save your token first.")).toBeVisible({
                timeout: POLLED_TWICE_MS,
              });
              await expect(choice(ui, "Yes, keep using it")).toBeChecked();
              await expect(tokenField(ui)).toHaveValue(`phc_typed_${id}`);
              await expect(ui.getByText(WARNING)).toBeVisible();
            });
          }),
      );
    },
  );

  test.layer(
    Layer.provideMerge(browser, e2eProject("e2e-first-run-elsewhere")),
  )((it) => {
    it.effect("warns before replacing a token that was set elsewhere", () =>
      Effect.gen(function* run() {
        const { id } = yield* E2EProject;
        const elsewhere = `phc_elsewhere_${id}`;
        yield* (yield* Projects).update(
          id,
          projectChanges({ api_token: elsewhere }),
        );
        const page = yield* openSetup;
        yield* page.use(async (ui) => {
          await chooseYes(ui);
          await tokenField(ui).fill(`phc_typed_${id}`);
          await expect(ui.getByText(WARNING)).toBeVisible();
          const writes: string[] = [];
          ui.on("request", (request) => {
            if (request.method() === "PATCH") {
              writes.push(request.url());
            }
          });
          await tokenField(ui).fill(elsewhere);
          await expect(ui.getByText(WARNING)).toHaveCount(0);
          await ui.getByRole("button", { name: "Save token" }).click();
          await expect(
            ui.getByRole("button", { name: "Saved" }),
          ).toBeDisabled();
          expect(writes).toEqual([]);
          await ui.reload();
          await expect(tokenField(ui)).toHaveValue(elsewhere);
        });
      }),
    );
  });

  test.layer(Layer.provideMerge(browser, e2eProject("e2e-first-run-tabs")))(
    (it) => {
      it.effect(
        "keeps the warning and the text when another tab saves a token meanwhile",
        () =>
          Effect.gen(function* run() {
            const { id } = yield* E2EProject;
            const page = yield* openSetup;
            yield* page.use(async (ui) => {
              await chooseYes(ui);
              await tokenField(ui).fill(`phc_typed_${id}`);
              await expect(ui.getByText(WARNING)).toBeVisible();
              const opened = ui.waitForEvent("popup");
              await ui.evaluate(() => {
                window.open(window.location.href);
              });
              const other = await opened;
              await chooseYes(other);
              await tokenField(other).fill(`phc_other_${id}`);
              await other.getByRole("button", { name: "Save token" }).click();
              await expect(
                other.getByRole("button", { name: "Saved" }),
              ).toBeVisible();
              await expect(ui.getByText("Save your token first.")).toHaveCount(
                0,
                {
                  timeout: POLLED_TWICE_MS,
                },
              );
              await expect(ui.getByText(WARNING)).toBeVisible();
              await expect(tokenField(ui)).toHaveValue(`phc_typed_${id}`);
            });
          }),
      );
    },
  );

  test.layer(Layer.provideMerge(browser, e2eProject("e2e-first-run-phone")))(
    (it) => {
      it.effect(
        "fits a phone, with both changed lines tinted as wide as the code",
        () =>
          Effect.gen(function* run() {
            const { id } = yield* E2EProject;
            const page = yield* openSetup;
            yield* page.use(async (ui) => {
              await ui.setViewportSize({ width: 390, height: 844 });
              await chooseYes(ui);
              await tokenField(ui).fill(`phc_${String(id).padEnd(43, "a")}`);
              await ui.getByRole("button", { name: "Save token" }).click();
              await expect(
                ui.getByRole("button", { name: "Saved" }),
              ).toBeVisible();
              const widths = await change(ui).evaluate((code) => ({
                page: document.documentElement.scrollWidth,
                code: code.scrollWidth,
                seen: code.clientWidth,
                lines: [...(code.firstElementChild?.children ?? [])].map(
                  (line) => line.clientWidth,
                ),
                tints: [...(code.firstElementChild?.children ?? [])].map(
                  (line) => getComputedStyle(line).backgroundImage,
                ),
              }));
              expect(widths.page).toBe(390);
              expect(widths.code).toBeGreaterThan(widths.seen);
              expect(new Set(widths.lines)).toEqual(new Set([widths.code]));
              const [before, removed, added, after] = widths.tints;
              expect([before, after]).toEqual(["none", "none"]);
              expect(removed).toContain("linear-gradient");
              expect(added).toContain("linear-gradient");
              expect(added).not.toBe(removed);
            });
          }),
      );
    },
  );
});
