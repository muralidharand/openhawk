import { Context, Effect, Layer } from "effect";
import { chromium, Playwright } from "effect-playwright";
import { expect, test } from "effect-playwright/test";
import { HttpClient, HttpClientRequest } from "effect/http";

import { dialectSql } from "./database.ts";
import { dateRange, pickDateRange } from "./date-range.ts";
import {
  api as projectApi,
  E2EProject,
  e2eProject,
  OPENHAWK_URL,
  literal,
  newPage,
  pageSnapshots,
  poll,
  sendSnapshots,
} from "./openhawk.ts";
import { lakeEvent } from "./seed-events.ts";
import { pagesFrom } from "./typed-pages-paging.ts";

const PERSON = "00000000-0000-4000-8000-00000000e2e1";
const PAGED = "00000000-0000-4000-8000-00000000e2e2";
const QUIET = "00000000-0000-4000-8000-00000000e2e8";
const SESSION = "typed-pages-session";
const PAGED_EVENTS = 30;
const PAGE_SIZE = 25;

class Browser extends Context.Service<
  Browser,
  { readonly browser: Playwright.Browser }
>()("openhawk/tests/typed-pages/Browser") {}

const browser = Layer.effect(
  Browser,
  Effect.gen(function* launch() {
    const playwright = yield* Playwright.Playwright;
    return { browser: yield* playwright.launchScoped(chromium) };
  }),
).pipe(Layer.provide(Playwright.layer));

const isoAgo = (milliseconds: number) =>
  new Date(Date.now() - milliseconds).toISOString();

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const person = (
  id: string,
  email: string,
  distinctIds: readonly [string, ...string[]],
) =>
  Effect.gen(function* insertPerson() {
    const project = yield* E2EProject;
    const values = `${literal(id)}, ${project.id}, ${literal(JSON.stringify({ email }))}, ${literal(distinctIds[0])}, 0`;
    yield* dialectSql({
      postgres: `insert into persons (id, project_id, properties, root_distinct_id, root_generation)
        values (${values})`,
      d1: `insert into persons (id, project_id, properties, root_distinct_id, root_generation, pk)
        select ${values}, coalesce(max(pk), 0) + 1 from persons`,
    });
    for (const distinctId of distinctIds) {
      const link = `${project.id}, ${literal(distinctId)}, ${literal(id)}`;
      yield* dialectSql({
        postgres: `insert into person_distinct_ids (project_id, distinct_id, person_id)
          values (${link})`,
        d1: `insert into person_distinct_ids (project_id, distinct_id, person_id, seq)
          select ${link}, coalesce(max(seq), 0) + 1 from person_distinct_ids`,
      });
    }
    for (const distinctId of distinctIds.slice(1)) {
      yield* dialectSql({
        postgres: "select 1",
        d1: `insert into basin_identity_outbox (project_id, distinct_id, seq)
          values (${project.id}, ${literal(distinctId)}, 1)`,
      });
    }
  });

const consoleError = (at: number) => ({
  type: 6,
  timestamp: at,
  data: {
    plugin: "rrweb/console@1",
    payload: { level: "error", payload: ["checkout failed"], trace: [] },
  },
});

const withPerson = Layer.effectDiscard(
  Effect.gen(function* seed() {
    yield* person(PERSON, "typed@e2e.test", ["typed-user", "typed-phone"]);
    yield* lakeEvent(
      "$pageview",
      "typed-user",
      isoAgo(HOUR),
      "https://shop.test/",
    );
    yield* lakeEvent(
      "signed_up",
      "typed-phone",
      isoAgo(40 * DAY),
      "https://shop.test/join",
    );
    yield* person(QUIET, "quiet@e2e.test", ["quiet-user"]);
    const left = literal(isoAgo(120 * DAY));
    const visited = `update persons set created_at = ${left}, last_seen_at = ${left} where id = ${literal(QUIET)}`;
    yield* dialectSql({ postgres: visited, d1: visited });
    yield* lakeEvent(
      "went_quiet",
      "quiet-user",
      isoAgo(120 * DAY),
      "https://shop.test/last",
    );
    const start = Date.now() - 5 * DAY;
    yield* sendSnapshots("typed-phone", SESSION, [
      ...pageSnapshots("https://shop.test/checkout", start),
      consoleError(start + 1000),
      consoleError(start + 2000),
      {
        type: 3,
        timestamp: start + 95_000,
        data: { source: 1, positions: [] },
      },
    ]);
    yield* poll(
      projectApi("/session_recordings/?date_from=-30d"),
      ({ text }) => {
        expect(text).toContain(SESSION);
      },
    );
  }),
);

const stepName = (index: number) => `step-${String(index).padStart(2, "0")}`;

const tiedTime = (base: number, index: number) =>
  new Date(base - HOUR * (Math.min(index, PAGE_SIZE - 2) + 1)).toISOString();

const withPagedPerson = Layer.effectDiscard(
  Effect.gen(function* seed() {
    yield* person(PAGED, "paged@e2e.test", ["paged-web", "paged-phone"]);
    const base = Date.now();
    yield* lakeEvent(
      "too_old",
      "paged-web",
      new Date(base - 10 * DAY).toISOString(),
      "https://shop.test/old",
    );
    for (let index = 1; index <= PAGED_EVENTS; index += 1) {
      yield* lakeEvent(
        stepName(index),
        index % 2 === 0 ? "paged-web" : "paged-phone",
        tiedTime(base, index),
        `https://shop.test/${String(index)}`,
      );
    }
  }),
);

const personless = Layer.effectDiscard(
  lakeEvent(
    "$pageview",
    "anonymous-visitor",
    isoAgo(2 * DAY),
    "https://shop.test/",
    true,
  ),
);

const SQL_API = /^\/api\/projects\/\d+\/query/u;

const openApp = (path: string) =>
  Effect.gen(function* signedInPage() {
    const { browser: launched } = yield* Browser;
    const project = yield* E2EProject;
    const page = yield* newPage.pipe(
      Effect.provideService(Playwright.Browser, launched),
    );
    const sandbox: string[] = [];
    yield* page.use(async (ui) => {
      ui.on("request", (request) => {
        if (
          SQL_API.test(new URL(request.url()).pathname) &&
          request.postData()?.includes("HogQLQuery") === true
        ) {
          sandbox.push(request.url());
        }
      });
    });
    yield* page.goto(`${OPENHAWK_URL}/project/${project.id}${path}`);
    return { page, sandbox };
  });

const capture = (name: string) =>
  Effect.gen(function* send() {
    const project = yield* E2EProject;
    const response = yield* HttpClient.execute(
      HttpClientRequest.post(`${OPENHAWK_URL}/i/v0/e/`).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          api_key: project.token,
          event: name,
          distinct_id: "first-visitor",
          properties: { $current_url: "https://shop.test/first" },
        }),
      ),
    );
    expect(response.status).toBe(200);
  });

const walkEvents = (path: string) =>
  Effect.gen(function* walk() {
    const { page, sandbox } = yield* openApp(path);
    const seen = yield* page.use(async (ui) => {
      const events = ui.getByRole("table", { name: "Events" });
      await expect(events.getByRole("row").nth(1)).toContainText(stepName(1));
      return pagesFrom(ui, []);
    });
    return { seen, sandbox };
  });

const EVERY_STEP = Array.from({ length: PAGED_EVENTS }, (_slot, at) =>
  stepName(at + 1),
);

test.describe(() => {
  test.layer(
    Layer.provideMerge(
      Layer.merge(browser, withPerson),
      e2eProject("e2e-typed-pages", { recording: true }),
    ),
  )((it) => {
    it.effect(
      "a person's page lists the events of both their distinct IDs and their recordings",
      () =>
        Effect.gen(function* run() {
          const { page, sandbox } = yield* openApp(`/people/${PERSON}`);
          yield* page.use(async (ui) => {
            await expect(
              ui.getByRole("heading", { name: "typed@e2e.test" }),
            ).toBeVisible();
            const events = ui.getByRole("table", { name: "Events" });
            await expect(events.getByRole("row")).toHaveCount(2);
            await pickDateRange(ui, "Last 90 days");
            await expect(events.getByRole("row")).toHaveCount(3);
            await expect(events.getByRole("row").nth(1)).toContainText(
              "Pageview",
            );
            await expect(events.getByRole("row").nth(2)).toContainText(
              "signed_up",
            );
            await expect(events).toContainText("/join");
            await ui
              .getByRole("navigation", { name: "Person" })
              .getByRole("link", { name: "Recordings" })
              .click();
            const recordings = ui.getByRole("table", { name: "Recordings" });
            await expect(recordings).toContainText("/checkout");
            await expect(recordings).toContainText("2 console errors");
            await expect(recordings).toContainText("1m 35s");
          });
          expect(sandbox).toEqual([]);
        }),
    );

    it.effect(
      "a person quiet for months opens on a range that holds their last visit",
      () =>
        Effect.gen(function* run() {
          const { page } = yield* openApp(`/people/${QUIET}`);
          yield* page.use(async (ui) => {
            await expect(
              ui.getByRole("table", { name: "Events" }),
            ).toContainText("went_quiet");
            await expect(dateRange(ui)).toContainText("All time");
            await pickDateRange(ui, "Last 24 hours");
            await expect(
              ui.getByText("No events in the last 24 hours"),
            ).toBeVisible();
          });
        }),
    );

    it.effect("the recordings page lists and searches recordings", () =>
      Effect.gen(function* run() {
        const { page, sandbox } = yield* openApp("/recordings");
        yield* page.use(async (ui) => {
          const recordings = ui.getByRole("table", { name: "Recordings" });
          await expect(recordings).toContainText("/checkout");
          await expect(recordings).toContainText("2 console errors");
          const search = ui.getByRole("searchbox", {
            name: "Search by email, name, ID or page",
          });
          const searchFor = async (text: string) => {
            await search.fill(text);
            await search.press("Enter");
          };
          await searchFor("nobody-here");
          await expect(ui.getByText("No matches")).toBeVisible();
          await searchFor("TYPED@e2e");
          await expect(recordings).toContainText("typed@e2e.test");
          await searchFor("nobody-here");
          await expect(ui.getByText("No matches")).toBeVisible();
          await searchFor("/CHECKOUT");
          await expect(recordings).toContainText("/checkout");
        });
        expect(sandbox).toEqual([]);
      }),
    );
  });

  test.layer(
    Layer.provideMerge(
      Layer.merge(browser, withPagedPerson),
      e2eProject("e2e-typed-pages-cursor"),
    ),
  )((it) => {
    it.effect(
      "a person's events page by cursor through events that share a time, with no gap, repeat or false end",
      () =>
        Effect.gen(function* run() {
          const { seen, sandbox } = yield* walkEvents(
            `/people/${PAGED}?range=7`,
          );
          expect(seen.map((page) => page.length)).toEqual([
            PAGE_SIZE,
            PAGED_EVENTS - PAGE_SIZE,
          ]);
          expect(seen.flat().toSorted()).toEqual(EVERY_STEP);
          expect(sandbox).toEqual([]);
        }),
    );
  });

  test.layer(
    Layer.provideMerge(
      Layer.merge(browser, personless),
      e2eProject("e2e-typed-pages-personless"),
    ),
  )((it) => {
    it.effect(
      "the dashboard sees personless events and doesn't ask for the first ones",
      () =>
        Effect.gen(function* run() {
          const project = yield* E2EProject;
          const { page } = yield* openApp("");
          yield* page.use(async (ui) => {
            const api = `${OPENHAWK_URL}/api/projects/${project.id}`;
            const status = await ui.request.get(api);
            expect(status.ok()).toBe(true);
            expect(await status.json()).toMatchObject({ ingested_event: true });
            const events = await ui.request.get(
              `${api}/events?${new URLSearchParams({ after: isoAgo(3 * DAY) }).toString()}`,
            );
            expect(events.ok()).toBe(true);
            expect(await events.json()).toMatchObject({
              results: [{ distinct_id: "anonymous-visitor" }],
            });
            await ui.reload();
            await expect(
              ui.getByRole("heading", { name: "Dashboard" }),
            ).toBeVisible();
            await expect(
              ui.getByText("Do you already have a PostHog project token?"),
            ).toHaveCount(0);
          });
        }),
    );
  });

  test.layer(
    Layer.provideMerge(browser, e2eProject("e2e-typed-pages-first-run")),
  )((it) => {
    it.effect(
      "a fresh project's default dashboard shows its first events",
      () =>
        Effect.gen(function* run() {
          const { page } = yield* openApp("");
          yield* page.use(async (ui) => {
            await expect(
              ui.getByText("Do you already have a PostHog project token?"),
            ).toBeVisible();
            await expect(ui.getByTestId("panel")).toHaveCount(0);
            await expect(
              ui.getByRole("button", { name: "Add chart" }),
            ).toHaveCount(0);
          });
          yield* capture("first_signup");
          yield* capture("first_signup");
          yield* page.use(async (ui) => {
            const top = ui.getByRole("article", { name: "Top events" });
            await expect(top).toBeVisible({ timeout: 30_000 });
            await expect(top).toContainText("first_signup");
            await expect(
              ui
                .getByRole("article", { name: "Events per day" })
                .locator(".recharts-surface"),
            ).toBeVisible();
            await ui.getByRole("button", { name: "Add chart" }).click();
            await ui
              .getByRole("dialog")
              .getByRole("button", { name: /^Unique users/u })
              .click();
            const raw = ui.getByRole("article", { name: "Unique users" });
            await expect(raw.locator(".recharts-surface")).toBeVisible({
              timeout: 20_000,
            });
          });
        }),
    );
  });
});
