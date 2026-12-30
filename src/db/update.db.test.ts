import { describe, expect, layer } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import type { Clock } from "effect";

import { EventCounts } from "../event-counts/event-counts.ts";
import { bucketReplayStore } from "../server/storage/replay-store.ts";
import { foldedApi } from "../server/testing/captured.ts";
import { servicesOn } from "../server/testing/databases.ts";
import { memoryBucket } from "../server/testing/memory-bucket.ts";
import { stoppedAt } from "../server/testing/projects.ts";
import {
  RELEASE,
  UPDATED,
  Update,
} from "../server/testing/released-install.ts";

const PROJECT = 1_798_483_800;
const KEY = "phx_update_test";
const NOW = "2026-12-29T21:00:00.000Z";
const SESSION = "0193f6d2-0000-7000-8000-0000000000aa";
const BOB = "2710ff6a-33d6-5feb-92a0-88c923c0506c";

const issuesOf = Schema.decodeUnknownSync(
  Schema.Struct({
    results: Schema.Array(
      Schema.Struct({ id: Schema.String, status: Schema.String }),
    ),
  }),
);

const install = Effect.gen(function* () {
  const api = yield* foldedApi(bucketReplayStore(memoryBucket()), undefined, 1);
  const clock = yield* Effect.clockWith((live) =>
    Effect.succeed<Clock.Clock>(stoppedAt(live, Date.parse(NOW) / 1000)),
  );
  const send = (
    path: string,
    method: "GET" | "PATCH" | "POST",
    body?: unknown,
  ) =>
    Effect.map(
      api.call(
        path,
        {
          method,
          headers: {
            authorization: `Bearer ${KEY}`,
            "content-type": "application/json",
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
        { clock },
      ),
      ({ status, body: answer }) => ({ status, body: answer }),
    );
  return {
    send,
    fold: api.fold,
    read: (path: string) => send(`/api/projects/${PROJECT}/${path}`, "GET"),
  };
});

describe.each(["postgres", "d1"] as const)(
  `an install of ${RELEASE} on %s, once updated`,
  { timeout: 60_000 },
  (name) => {
    layer(Layer.empty, { excludeTestServices: true })((suite) => {
      suite.layer(servicesOn(UPDATED[name]), { buildPerTest: true })((it) => {
        it.effect("has every row it had", () =>
          Effect.gen(function* () {
            const { before, after } = yield* Update;
            expect(before).toMatchObject({ persons: 1, session_recordings: 1 });
            expect(
              Object.keys(before).filter(
                (table) => (after[table] ?? 0) < (before[table] ?? 0),
              ),
              "The update removed rows from these tables. If their data moved to another table on purpose, leave them out here and check the new table.",
            ).toEqual([]);
          }),
        );

        it.effect("still counts the events it had", () =>
          Effect.gen(function* () {
            const counts = yield* EventCounts;
            expect(yield* counts.inRange(PROJECT, {})).toBe(6);
          }),
        );

        it.effect.each([
          {
            label: "the project",
            path: "",
            body: {
              name: "Shop",
              api_token: "phc_shop",
              ingested_event: true,
              session_recording_opt_in: true,
            },
          },
          {
            label: "people",
            path: "persons/",
            body: {
              results: [
                {
                  distinct_ids: ["anon", "ann"],
                  properties: {
                    email: "ann@shop.example",
                    plan: "paid",
                    first_page: "/",
                  },
                },
              ],
            },
          },
          {
            label: "deletions",
            path: "persons/deletion_status/",
            body: { results: [{ person_uuid: BOB, status: "pending" }] },
          },
          {
            label: "groups",
            path: "groups/?group_type_index=0",
            body: {
              results: [
                {
                  group_key: "acme",
                  group_properties: { name: "Acme", seats: 5 },
                },
              ],
            },
          },
          {
            label: "errors",
            path: "error_tracking/issues/",
            body: {
              results: [
                { status: "resolved", first_seen: "2026-12-28T18:50:00Z" },
              ],
            },
          },
          {
            label: "recordings",
            path: "session_recordings/?date_from=2026-12-01",
            body: {
              results: [
                {
                  id: SESSION,
                  start_url: "https://shop.example/",
                  recording_duration: 1,
                  person: { name: "ann@shop.example" },
                },
              ],
            },
          },
          {
            label: "dashboards",
            path: "dashboards/2/",
            body: {
              name: "Orders",
              description: "What we sell",
              pinned: true,
              tiles: [
                {
                  insight: {
                    name: "Orders per day",
                    query: { source: { series: [{ event: "order_placed" }] } },
                  },
                },
              ],
            },
          },
        ] as const)("still shows $label", ({ path, body }) =>
          Effect.gen(function* () {
            const { read } = yield* install;
            expect(yield* read(path)).toMatchObject({ status: 200, body });
          }),
        );

        it.effect("adds new events to the people and errors it had", () =>
          Effect.gen(function* () {
            const { send, fold, read } = yield* install;
            const [old] = issuesOf(
              (yield* read("error_tracking/issues/")).body,
            ).results;
            const sent = yield* send("/batch/", "POST", {
              api_key: "phc_shop",
              batch: [
                {
                  event: "$set",
                  distinct_id: "anon",
                  timestamp: NOW,
                  properties: { $set: { plan: "free" } },
                },
                {
                  event: "$exception",
                  distinct_id: "ann",
                  timestamp: NOW,
                  properties: {
                    $exception_fingerprint: "checkout",
                    $exception_list: [
                      { type: "TypeError", value: "Card is missing" },
                    ],
                  },
                },
              ],
            });
            expect(sent.status).toBe(200);
            yield* fold;
            expect(yield* read("persons/")).toMatchObject({
              body: {
                results: [
                  {
                    distinct_ids: ["anon", "ann"],
                    properties: { email: "ann@shop.example", plan: "free" },
                  },
                ],
              },
            });
            expect(
              issuesOf((yield* read("error_tracking/issues/")).body).results,
            ).toEqual([{ id: old?.id, status: "active" }]);
          }),
        );

        it.effect("still refuses a token that another project gave up", () =>
          Effect.gen(function* () {
            const { send } = yield* install;
            const made = yield* send("/api/projects/", "POST", {
              name: "Second",
            });
            expect(made.status).toBe(201);
            const { id } = Schema.decodeUnknownSync(
              Schema.Struct({ id: Schema.Finite }),
            )(made.body);
            expect(
              yield* send(`/api/projects/${id}/`, "PATCH", {
                api_token: "phc_before",
              }),
            ).toMatchObject({ status: 400, body: { code: "unique" } });
          }),
        );
      });
    });
  },
);
