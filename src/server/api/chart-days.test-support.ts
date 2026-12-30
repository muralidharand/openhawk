import { expect } from "@effect/vitest";
import { Effect, Schema } from "effect";

import type { PanelQuery } from "../../client/api/dashboards.ts";
import { drillOf } from "../../client/panels/drill.ts";
import { bucketReplayStore } from "../storage/replay-store.ts";
import { foldedApi } from "../testing/captured.ts";
import { portableSql } from "../testing/databases.ts";
import { addKey } from "../testing/keys.ts";
import { memoryBucket } from "../testing/memory-bucket.ts";
import { addProject } from "../testing/projects.ts";
import { StoredQuery } from "./request-bodies.ts";

const KEY = "phx_chart_days";
const TOKEN = "phc_a";
const FOREVER_DAYS = 36_500;

export const trendRows = Schema.decodeUnknownSync(
  Schema.Struct({
    results: Schema.Tuple([
      Schema.Struct({
        data: Schema.Array(Schema.Finite),
        days: Schema.Array(Schema.String),
      }),
    ]),
  }),
);
export const sqlRows = Schema.decodeUnknownSync(
  Schema.Struct({ results: Schema.Array(Schema.Array(Schema.Unknown)) }),
);
const saved = Schema.decodeUnknownSync(
  Schema.Struct({ query: StoredQuery, timezone: Schema.String }),
);

export const sqlBehind = (chart: PanelQuery) => {
  const drill = drillOf(chart);
  if (drill?.to !== "/project/$projectId/sql") {
    throw new Error("the chart opens no SQL");
  }
  return drill.q;
};

export const minutesFrom = (start: string, minutes: number) =>
  new Date(Date.parse(start) + minutes * 60_000).toISOString();

export const totals = Schema.decodeUnknownSync(
  Schema.Struct({
    results: Schema.Array(Schema.Struct({ aggregated_value: Schema.Finite })),
  }),
);

const visited = (timestamp: string): object => ({
  event: "visit",
  distinct_id: "ann",
  timestamp,
});

export const started = (
  timezone: string,
  visits: readonly string[],
  sent: (timestamp: string) => object = visited,
) =>
  Effect.gen(function* () {
    yield* addProject(TOKEN, { retentionDays: 2558, settings: { timezone } });
    yield* addKey(KEY);
    const api = yield* foldedApi(bucketReplayStore(memoryBucket()));
    const post = (path: string, body: unknown) =>
      Effect.map(
        api.call(path, {
          method: "POST",
          headers: {
            authorization: `Bearer ${KEY}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
        (answer) => {
          expect(answer.status, answer.text).toBeLessThan(300);
          return answer.body;
        },
      );
    yield* post("/batch/", {
      api_key: TOKEN,
      batch: visits.map((timestamp) => sent(timestamp)),
    });
    yield* api.fold;
    for (const [at, start] of visits.entries()) {
      yield* portableSql(`insert into session_recordings
        (project_id, session_id, distinct_id, first_timestamp, last_timestamp, retention_period_days, first_received_at)
        values (1, 's-${at}', 'ann', '${start}', '${start}', ${FOREVER_DAYS}, '${start}')`);
    }
    return {
      save: (query: unknown) =>
        Effect.map(
          post("/api/projects/1/insights/", { name: "Visits", query }),
          saved,
        ),
      ask: (query: unknown) => post("/api/projects/1/query/", { query }),
    };
  });
