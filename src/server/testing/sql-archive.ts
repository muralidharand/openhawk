import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { EventQuery } from "../storage/event-query.ts";
import type { StreamRecord } from "../storage/stream-record.ts";
import { dataFusionForSqlite } from "./datafusion-sqlite.ts";
import { archiveQuery, issueArchive } from "./issue-archive.ts";

const COLUMN = String.raw`"[^"]+"\."[^"]+"`;

export const hawkqlSyntax = (sql: string) =>
  sql
    .replaceAll(
      new RegExp(String.raw`CAST\((?<column>${COLUMN}) AS DATE\)`, "gu"),
      "date($<column>)",
    )
    .replaceAll(/\bchr\(/gu, "char(")
    .replaceAll(
      /\(CAST\('(?<now>[^']+)' AS TIMESTAMP\) - INTERVAL '(?<days>\d+) days'\)/gu,
      "strftime('%Y-%m-%dT%H:%M:%f000Z', '$<now>', '-$<days> days')",
    );

export const sample = (
  project: number,
  index: number,
  size = 0,
): StreamRecord => ({
  project_id: project,
  uuid: `0193f6d2-7c1e-7000-8000-${String(index).padStart(12, "0")}`,
  event: `event-p${project}`,
  distinct_id: `user-${project}`,
  properties: JSON.stringify(
    size ? { padding: "x".repeat(size) } : { secret: `p${project}` },
  ),
  timestamp: "2026-12-07T13:00:00.000Z",
  received_at: "2026-12-07T13:00:00.000Z",
  kind: "event",
  session_id: null,
  request_index: 0,
});

export interface DelayProbe {
  interrupted: boolean;
  started: boolean;
}
export const withSqlArchive = <Value, Failure, Requirements>(
  call: Effect.Effect<Value, Failure, Requirements>,
  rows: readonly StreamRecord[],
  control?: DelayProbe | "error",
  transform = (sql: string) => dataFusionForSqlite(hawkqlSyntax(sql)),
) => {
  const archive = issueArchive(rows, transform);
  if (control === "error") {
    archive.client = HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          Response.json(
            { success: false, errors: [{ message: "unknown field" }] },
            { status: 400 },
          ),
        ),
      ),
    );
  } else if (control) {
    archive.client = HttpClient.make(() =>
      Effect.gen(function* () {
        control.started = true;
        return yield* Effect.never.pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              control.interrupted = true;
            }),
          ),
        );
      }),
    );
  }
  return Effect.provideService(call, EventQuery, archiveQuery(archive));
};
