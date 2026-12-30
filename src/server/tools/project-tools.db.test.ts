import { beforeAll, expect, layer } from "@effect/vitest";
import { listTools } from "@every-app/sdk/testing";
import { Effect, Layer, Predicate } from "effect";

import {
  adminLayer,
  adminQuery,
  SEED_TIMEOUT_MS,
} from "../testing/admin-database.ts";
import {
  addToolEvents,
  answer,
  answerText,
  refusal,
  seedTools,
  sinkLayer,
  worker,
} from "../testing/tools.ts";

beforeAll(() => seedTools, SEED_TIMEOUT_MS);

const inProject = { project_id: 1, id: 1 };

const VALID: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  dashboard_create: { project_id: 1, name: "Unwanted" },
  dashboard_update: { ...inProject, name: "Unwanted" },
  dashboard_delete: inProject,
  insight_create: { project_id: 1, query: { kind: "TrendsQuery" } },
  insight_update: { ...inProject, name: "Unwanted" },
  insight_delete: inProject,
  error_tracking_issues_partial_update: {
    project_id: 1,
    id: "0193f6d2-7c1e-7000-8000-000000000001",
    status: "resolved",
  },
  persons_bulk_delete: { project_id: 1, distinct_ids: ["user-1"] },
  project_create: { name: "Unwanted" },
  project_settings_update: { id: 1, timezone: "Asia/Tokyo" },
  session_recording_delete: { project_id: 1, id: "session-1" },
};

const keys = (value: unknown): readonly string[] =>
  Predicate.isObject(value) ? Object.keys(value) : [];

const recording = (on: boolean) => ({ id: 2, session_recording_opt_in: on });

layer(Layer.merge(adminLayer, sinkLayer), { excludeTestServices: true })(
  "OpenHawk's project tools",
  (it) => {
    it.effect(
      "update a project's PostHog settings and leave its secrets out, as PostHog's tools do",
      () =>
        Effect.gen(function* test() {
          const updated = yield* answer("project_settings_update", {
            id: 2,
            timezone: "Europe/Paris",
            week_start_day: 1,
          });
          expect(updated).toMatchObject({
            id: 2,
            timezone: "Europe/Paris",
            week_start_day: 1,
          });
          for (const secret of [
            "api_token",
            "live_events_token",
            "heatmaps_screenshot_secret",
            "default_modifiers",
          ]) {
            expect(keys(updated)).not.toContain(secret);
          }
          const shown = yield* answer("project_get", { id: 2 });
          expect(shown).toMatchObject({ timezone: "Europe/Paris" });
          expect(keys(shown)).toContain("api_token");
          expect(keys(shown)).not.toContain("live_events_token");
          yield* answer("project_settings_update", {
            id: 2,
            timezone: "UTC",
            week_start_day: null,
          });
        }),
    );

    it.effect(
      "replace a project's token only after a confirmation, and only for admins",
      () =>
        Effect.gen(function* test() {
          const before = yield* answer("project_get", { id: 2 });
          const change = { id: 2, api_token: "phc_moved_from_posthog" };
          for (const sent of [
            change,
            { ...change, confirm_api_token_change: false },
          ]) {
            const warning = yield* refusal("project_settings_update", sent);
            expect(warning).toContain("ask them to confirm");
            expect(warning).toContain("forwarding (FORWARD_TO) has to be on");
          }
          const confirmed = { ...change, confirm_api_token_change: true };
          expect(
            yield* refusal("project_settings_update", confirmed, "member"),
          ).toContain("Only project admins can modify these settings");
          expect(yield* answer("project_get", { id: 2 })).toEqual(before);
          expect(
            keys(yield* answer("project_settings_update", confirmed)),
          ).not.toContain("api_token");
          expect(yield* answer("project_get", { id: 2 })).toMatchObject({
            api_token: change.api_token,
          });
          expect(
            keys(yield* answer("project_settings_update", change)),
          ).toContain("name");
        }),
    );

    it.effect("turn session recording on", () =>
      Effect.gen(function* test() {
        yield* answer("project_settings_update", recording(false));
        expect(yield* answer("project_get", { id: 2 })).toMatchObject(
          recording(false),
        );
        expect(
          yield* answer("project_settings_update", recording(true)),
        ).toMatchObject(recording(true));
        expect(yield* answer("project_get", { id: 2 })).toMatchObject(
          recording(true),
        );
      }),
    );

    it.effect("run SQL in the timezone they set", () =>
      Effect.gen(function* test() {
        const remove = addToolEvents(1, {
          event: "zoned",
          timestamp: "2026-12-08T03:30:00.000000Z",
        });
        yield* Effect.addFinalizer(() => Effect.sync(remove));
        yield* answer("project_settings_update", {
          id: 1,
          timezone: "America/New_York",
        });
        const shown = yield* answerText("execute_sql", {
          project_id: 1,
          query:
            "select toDate(timestamp) as day, timestamp from events where event = 'zoned'",
        });
        yield* answer("project_settings_update", { id: 1, timezone: "UTC" });
        expect(shown).toMatch(
          /2026-12-07\W+2026-12-07T22:30:00(?:\.0+)?-05:00/u,
        );
      }),
    );

    it.effect(
      "refuse project_id instead of changing the only open project",
      () =>
        Effect.gen(function* test() {
          yield* adminQuery(
            "update projects set deleting_at = now() where id > 1",
          );
          const before = yield* answer("project_get", {});
          expect(before).toMatchObject({ id: 1 });
          for (const key of ["project_id", "projectId"]) {
            expect(
              yield* refusal("project_settings_update", {
                [key]: 2,
                timezone: "Asia/Tokyo",
              }),
            ).toContain("Pass the project's ID as id");
            expect(yield* refusal("project_get", { [key]: 2 })).toContain(
              "Pass the project's ID as id",
            );
          }
          expect(yield* answer("project_get", {})).toEqual(before);
        }).pipe(
          Effect.ensuring(
            Effect.ignore(
              adminQuery("update projects set deleting_at = null where id > 1"),
            ),
          ),
        ),
    );

    it.effect(
      "refuse a misspelled safety option before deleting the person",
      () =>
        Effect.gen(function* test() {
          const sent = { project_id: 1, distinct_ids: ["user-1"] };
          expect(
            yield* refusal("persons_bulk_delete", {
              ...sent,
              delete_events: true,
              keep_persons: true,
            }),
          ).toContain('"keep_persons"');
          expect(
            yield* answer("persons_list", { project_id: 1 }),
          ).toMatchObject({ results: [{ distinct_ids: ["user-1"] }] });
        }),
    );

    it.effect(
      "say why people can't be deleted after going back a version",
      () =>
        Effect.gen(function* test() {
          const sent = { project_id: 1, distinct_ids: ["user-1"] };
          yield* Effect.acquireRelease(
            adminQuery(
              "create table openhawk_deletion_level (level integer not null)",
            ),
            () =>
              Effect.orDie(adminQuery("drop table openhawk_deletion_level")),
          );
          expect(yield* refusal("persons_bulk_delete", sent)).toBe(
            "This database was updated by a newer version of OpenHawk. Update again, then delete.",
          );
          expect(
            yield* answer("persons_list", { project_id: 1 }),
          ).toMatchObject({ results: [{ distinct_ids: ["user-1"] }] });
        }),
    );

    it.effect("refuse an unknown input on every tool that writes", () =>
      Effect.gen(function* test() {
        const { tools } = yield* Effect.promise(() => listTools(worker));
        const writers = tools.filter(({ risk }) => risk !== "read");
        expect(writers.length).toBeGreaterThan(0);
        for (const { name } of writers) {
          expect(
            yield* refusal(name, { ...VALID[name], not_an_input: 1 }),
          ).toContain('"not_an_input"');
        }
      }),
    );
  },
);
