import type { Page } from "@playwright/test";
import { Context, Effect, Layer } from "effect";
import { chromium, Playwright } from "effect-playwright";
import { expect, test } from "effect-playwright/test";

import {
  E2EProject,
  e2eProject,
  OPENHAWK_URL,
  scopedProject,
} from "./openhawk.ts";

class Browser extends Context.Service<
  Browser,
  { readonly browser: Playwright.Browser }
>()("openhawk/tests/settings-and-keyboard/Browser") {}

const launched = Layer.effect(
  Browser,
  Effect.gen(function* launch() {
    const playwright = yield* Playwright.Playwright;
    return { browser: yield* playwright.launchScoped(chromium) };
  }),
).pipe(Layer.provide(Playwright.layer));

const openSettings = (colorScheme: "light" | "dark") =>
  Effect.gen(function* open() {
    const { browser } = yield* Browser;
    const project = yield* E2EProject;
    const page = yield* Effect.acquireRelease(
      browser.newPage({
        permissions: ["local-network-access"],
        colorScheme,
      }),
      (each) => Effect.ignore(each.close),
    );
    yield* page.goto(`${OPENHAWK_URL}/project/${project.id}/settings`);
    return page;
  });

const resolved = (
  ui: Page,
  property: "outline-color" | "border-radius",
  value: string,
) =>
  ui.evaluate(
    ([name, token]) => {
      const probe = document.createElement("div");
      probe.style.setProperty(name, token);
      if (name === "outline-color") {
        probe.style.outlineStyle = "solid";
      }
      document.body.appendChild(probe);
      const style = getComputedStyle(probe);
      const answer =
        name === "outline-color"
          ? style.outlineColor
          : style.borderTopLeftRadius;
      probe.remove();
      return answer;
    },
    [property, value] as const,
  );

const tabTo = async (ui: Page, name: string, left = 20): Promise<void> => {
  if (left === 0) {
    throw new Error(`Tab never reached ${name}`);
  }
  await ui.keyboard.press("Tab");
  const focused = await ui.evaluate(
    () => document.activeElement?.textContent.trim() ?? "",
  );
  return focused === name ? undefined : tabTo(ui, name, left - 1);
};

const expectSnippet = async (ui: Page, token: string) => {
  await expect(ui.getByRole("dialog")).toHaveCount(0);
  await expect(ui.locator("pre", { hasText: "posthog.init" })).toContainText(
    `"${token}"`,
  );
};

const expectToken = async (ui: Page, token: string) => {
  await expectSnippet(ui, token);
  await expect(ui.locator("pre", { hasText: /^phc_/u })).toHaveText(token);
};

test.describe(() => {
  test.layer(Layer.provideMerge(launched, e2eProject("e2e-settings-keys")))(
    (it) => {
      it.effect("the first Tab stop skips the sidebar to the page", () =>
        Effect.gen(function* run() {
          const page = yield* openSettings("light");
          yield* page.use(async (ui) => {
            await expect(
              ui.getByRole("button", { name: "New key" }),
            ).toBeVisible();
            const before = ui.url();
            await ui.keyboard.press("Tab");
            const skip = ui.getByRole("link", { name: "Skip to content" });
            await expect(skip).toBeFocused();
            const box = await skip.boundingBox();
            expect(box?.width ?? 0).toBeGreaterThan(40);
            await ui.keyboard.press("Enter");
            await expect(ui.getByRole("main")).toBeFocused();
            expect(ui.url()).toBe(before);
            await ui.keyboard.press("Tab");
            const landed = await ui.evaluate(() => ({
              inSidebar:
                document.activeElement?.closest('[data-slot="sidebar"]') !==
                null,
              inMain: document.activeElement?.closest("main") !== null,
            }));
            expect(landed).toEqual({ inSidebar: false, inMain: true });
          });
        }),
      );

      it.effect("choosing the current project stays on the page", () =>
        Effect.gen(function* run() {
          const page = yield* openSettings("light");
          yield* page.use(async (ui) => {
            await expect(
              ui.getByRole("button", { name: "New key" }),
            ).toBeVisible();
            await ui.getByRole("combobox", { name: "Project" }).click();
            await ui.getByRole("option", { selected: true }).click();
            await expect(ui.getByRole("listbox")).toHaveCount(0);
            await expect(ui).toHaveURL(/\/settings$/u);
          });
        }),
      );

      for (const scheme of ["light", "dark"] as const) {
        it.effect(
          `a focused sidebar row shows a rounded focus ring in ${scheme}`,
          () =>
            Effect.gen(function* run() {
              const page = yield* openSettings(scheme);
              yield* page.use(async (ui) => {
                await expect(
                  ui.getByRole("heading", { name: "Settings" }),
                ).toBeVisible();
                await tabTo(ui, "People");
                const ring = await ui.evaluate(() => {
                  const style = getComputedStyle(
                    document.activeElement ?? document.body,
                  );
                  return {
                    style: style.outlineStyle,
                    width: style.outlineWidth,
                    offset: style.outlineOffset,
                    color: style.outlineColor,
                    radius: style.borderTopLeftRadius,
                  };
                });
                expect(ring).toEqual({
                  style: "solid",
                  width: "2px",
                  offset: "-2px",
                  color: await resolved(ui, "outline-color", "var(--o-focus)"),
                  radius: await resolved(ui, "border-radius", "var(--o-r-ctl)"),
                });
                expect(ring.radius).not.toBe("0px");
                expect(ring.color).not.toBe("rgb(255, 255, 255)");
              });
            }),
        );
      }

      it.effect(
        "the key dialog asks for a missing label and says which access is read only",
        () =>
          Effect.gen(function* run() {
            const page = yield* openSettings("light");
            yield* page.use(async (ui) => {
              await ui.getByRole("button", { name: "New key" }).click();
              const dialog = ui.getByRole("dialog");
              const label = dialog.getByLabel("Label");
              const create = dialog.getByRole("button", { name: "Create key" });
              await expect(dialog.getByText("Add a label.")).toHaveCount(0);
              await create.click();
              await expect(label).toHaveAccessibleDescription("Add a label.");
              await expect(dialog.getByText("Add a label.")).toBeVisible();
              await label.fill("E2E hint key");
              await expect(label).toHaveAccessibleDescription("");
              await expect(dialog.getByText("Add a label.")).toHaveCount(0);

              await Promise.all(
                ["Group", "Query", "User"].map(async (object) => {
                  const write = dialog
                    .getByRole("radiogroup", { name: object })
                    .getByRole("radio", { name: "Write" });
                  await expect(write).toBeDisabled();
                  await expect(
                    write.getByTitle("Read only in OpenHawk"),
                  ).toBeVisible();
                }),
              );
              const personWrite = dialog
                .getByRole("radiogroup", { name: "Person" })
                .getByRole("radio", { name: "Write" });
              await expect(personWrite).toBeEnabled();
              await expect(
                personWrite.getByTitle("Read only in OpenHawk"),
              ).toHaveCount(0);

              await dialog.getByRole("combobox", { name: "Preset" }).click();
              await ui
                .getByRole("option", { name: "Analytics queries", exact: true })
                .click();
              await expect(
                dialog
                  .getByRole("radiogroup", { name: "Query" })
                  .getByRole("radio", { name: "Read" }),
              ).toBeChecked();
              await Promise.all(
                ["Dashboard", "Error tracking", "Person", "Project"].map(
                  async (object) => {
                    await expect(
                      dialog
                        .getByRole("radiogroup", { name: object })
                        .getByRole("radio", { name: "No access" }),
                    ).toBeChecked();
                  },
                ),
              );
              await dialog.getByRole("button", { name: "Cancel" }).click();
            });
          }),
      );

      it.effect("the existing token dialog warns what replacing does", () =>
        Effect.gen(function* run() {
          const page = yield* openSettings("light");
          yield* page.use(async (ui) => {
            await ui
              .getByRole("button", { name: "Use existing token…" })
              .click();
            const dialog = ui.getByRole("dialog", {
              name: "Use existing token",
            });
            await expect(dialog).toBeVisible();
            await expect(
              dialog.getByText(
                "Paste the project token your app already sends.",
                { exact: false },
              ),
            ).toBeVisible();
            await expect(
              dialog.getByLabel("Project token"),
            ).toHaveAccessibleDescription(
              "Apps still sending the current token will stop being recorded.",
            );
            await dialog.getByRole("button", { name: "Cancel" }).click();
          });
        }),
      );

      it.effect("an existing token that couldn't be saved stays typed", () =>
        Effect.gen(function* run() {
          const { id } = yield* E2EProject;
          const page = yield* openSettings("light");
          yield* page.use(async (ui) => {
            await ui
              .getByRole("button", { name: "Use existing token…" })
              .click();
            const token = ui.getByLabel("Project token");
            await token.fill(`phc_settings_${id}`);
            await ui.context().setOffline(true);
            await ui.getByRole("button", { name: "Save token" }).click();
            await expect(ui.getByText("didn't load").first()).toBeVisible();
            await expect(token).toHaveValue(`phc_settings_${id}`);
            await ui.context().setOffline(false);
            await ui.getByRole("button", { name: "Save token" }).click();
            await expectToken(ui, `phc_settings_${id}`);
          });
        }),
      );

      for (const [button, field] of [
        ["Use existing token…", "Project token"],
        ["New key", "Label"],
      ] as const) {
        it.effect(
          `going back to another project closes the "${button}" dialog`,
          () =>
            Effect.gen(function* run() {
              const other = yield* scopedProject("e2e settings B");
              const page = yield* openSettings("light");
              yield* page.use(async (ui) => {
                const project = ui.getByRole("combobox", { name: "Project" });
                const shown = await project.textContent();
                const openDialog = ui.getByRole("button", { name: button });
                const option = ui.getByRole("option", {
                  name: "e2e settings B",
                });
                await expect(async () => {
                  await project.click();
                  await expect(option).toBeVisible({ timeout: 1000 });
                }).toPass();
                await option.click();
                await expect(project).toHaveText("e2e settings B");
                await ui.getByRole("link", { name: "Settings" }).click();
                await expect(ui).toHaveURL(
                  `${OPENHAWK_URL}/project/${other.id}/settings`,
                );
                await openDialog.click();
                await ui
                  .getByRole("dialog")
                  .getByLabel(field, { exact: true })
                  .fill("phc_for_project_b");
                await ui.evaluate("history.go(-2)");
                await expect(project).toHaveText(shown ?? "");
                await expect(openDialog).toBeVisible();
                await expect(ui.getByRole("dialog")).toBeHidden();
              });
            }),
        );
      }
    },
  );
});
