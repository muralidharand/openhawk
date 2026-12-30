import { and, asc, eq, isNotNull, isNull, notInArray, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { Array, Effect, Layer, Schema } from "effect";

import { D1, valuesOf } from "../db/d1.ts";
import {
  replayErasures,
  sessionRecordingBlocks,
  sessionRecordings,
} from "../db/tables/sqlite/core.ts";
import { now } from "../db/tables/sqlite/time.ts";
import { onClock } from "../event-counts/layer-d1-clock.ts";
import type { QueuedSession } from "../server/storage/replay-erasures.ts";
import type { Bucket } from "../shared/dashboard-ranges.ts";
import { findPage, kept } from "./layer-d1-page.ts";
import {
  DayCount,
  RecordingRow,
  Recordings,
  RecordingSummary,
} from "./recordings.ts";
import type { PendingPage, RecordingDays } from "./recordings.ts";

const firstOf = (column: string) => sql`(
  select x.${sql.identifier(column)} from session_recording_blocks x
  where x.project_id = b.project_id and x.session_id = b.session_id
    and x.${sql.identifier(column)} is not null
  order by x.start_time, x.uuid limit 1)`;

const STARTS: Readonly<Record<Bucket, (time: SQL) => SQL>> = {
  day: (time) => sql`substr(${time}, 1, 10)`,
  hour: (time) => sql`substr(${time}, 1, 13) || ':00:00Z'`,
  minute: (time) => sql`substr(${time}, 1, 16) || ':00Z'`,
};

const reads = (database: D1["Service"]) => {
  const { db, rows } = database;
  return {
    get: (projectId: number, session: string) =>
      Effect.map(
        rows(
          RecordingRow,
          db.all(sql`
            select r.session_id as "sessionId", r.distinct_id as "distinctId",
              r.first_timestamp as "firstTimestamp",
              r.last_timestamp as "lastTimestamp",
              r.created_at as "createdAt",
              r.retention_period_days as "retentionDays"
            from session_recordings r
            where r.project_id = ${projectId} and r.session_id = ${session}
              and ${kept}
          `),
        ),
        Array.head,
      ),
    page: findPage(database),
    summaries: (projectId: number, sessions: readonly string[]) =>
      rows(
        RecordingSummary,
        db.all(sql`
          select b.session_id as "sessionId", count(*) as blocks,
            sum(b.click_count) as "clickCount",
            sum(b.keypress_count) as "keypressCount",
            sum(b.mouse_activity_count) as "mouseActivityCount",
            sum(b.console_log_count) as "consoleLogCount",
            sum(b.console_warn_count) as "consoleWarnCount",
            sum(b.console_error_count) as "consoleErrorCount",
            sum(b.active_milliseconds) as "activeMilliseconds",
            sum(b.event_count) as "eventCount",
            sum(b.size) as "totalSize",
            ${firstOf("first_url")} as "firstUrl",
            ${firstOf("snapshot_source")} as "snapshotSource",
            ${firstOf("snapshot_library")} as "snapshotLibrary"
          from session_recording_blocks b
          where b.project_id = ${projectId}
            and b.session_id in ${valuesOf(sessions)}
          group by b.project_id, b.session_id
        `),
      ),
    blockKeys: (projectId: number, session: string) =>
      Effect.map(
        rows(
          Schema.Struct({ key: Schema.String }),
          db
            .select({ key: sessionRecordingBlocks.objectKey })
            .from(sessionRecordingBlocks)
            .where(
              and(
                eq(sessionRecordingBlocks.projectId, projectId),
                eq(sessionRecordingBlocks.sessionId, session),
              ),
            )
            .orderBy(asc(sessionRecordingBlocks.objectKey)),
        ),
        (found) => found.map(({ key }) => key),
      ),
    perDay: (
      projectId: number,
      { since, until, clock, bucket }: RecordingDays,
      page: { readonly limit: number; readonly offset: number },
    ) =>
      rows(
        DayCount,
        db.all(sql`
          select ${STARTS[bucket](onClock(sql`r.first_timestamp`, clock))} as day, count(*) as value
          from session_recordings r
          where r.project_id = ${projectId} and ${kept}
            and r.expires_at >= ${now}
            and r.first_timestamp >= ${since}
            ${until === undefined ? sql`` : sql`and r.first_timestamp <= ${until}`}
          group by day order by day limit ${page.limit} offset ${page.offset}
        `),
      ),
    keptSessions: (projectId: number, sessions: readonly string[]) =>
      Effect.map(
        rows(
          Schema.Struct({
            sessionId: Schema.String,
            receivedAt: Schema.String,
            retired: Schema.fromJsonString(Schema.Array(Schema.String)),
          }),
          db.all(sql`
            select r.session_id as "sessionId",
              r.first_received_at as "receivedAt",
              coalesce(e.retired_through, '[]') as retired
            from session_recordings r
            left join basin_erasure e
              on e.project_id = r.project_id and e.distinct_id = r.distinct_id
              and e.profile_generation > 0
            where r.project_id = ${projectId}
              and r.session_id in ${valuesOf(sessions)}
              and ${kept}
          `),
        ),
        (found) =>
          new Map(
            found.map(({ sessionId, receivedAt, retired }) => [
              sessionId,
              receivedAt <= (retired.at(-1) ?? "")
                ? retired.filter((through) => through < receivedAt).length
                : null,
            ]),
          ),
      ),
    expired: (projectId: number, before: string, limit: number) =>
      Effect.map(
        rows(
          Schema.Struct({ sessionId: Schema.String }),
          db
            .select({ sessionId: sessionRecordings.sessionId })
            .from(sessionRecordings)
            .where(
              and(
                eq(sessionRecordings.projectId, projectId),
                sql`${sessionRecordings.expiresAt} < ${before}`,
              ),
            )
            .orderBy(
              asc(sessionRecordings.expiresAt),
              asc(sessionRecordings.sessionId),
            )
            .limit(limit),
        ),
        (found) => found.map(({ sessionId }) => sessionId),
      ),
  };
};

const Queued = Schema.Struct({
  projectId: Schema.Finite,
  sessionId: Schema.String,
  generation: Schema.Finite,
});

const queued = {
  projectId: replayErasures.projectId,
  sessionId: replayErasures.sessionId,
  generation: replayErasures.generation,
};

const erasures = ({ db, rows }: D1["Service"]) => {
  const { erasedAt, projectId, queuedAt, resweepDoneAt, sessionId } =
    replayErasures;
  return {
    pendingErasures: ({ limit, after, skipProjects }: PendingPage) =>
      rows(
        Schema.Struct({ ...Queued.fields, queuedAt: Schema.String }),
        db
          .select({
            ...queued,
            queuedAt: sql`${queuedAt}`.mapWith(String).as("queued"),
          })
          .from(replayErasures)
          .where(
            and(
              isNull(erasedAt),
              after === undefined
                ? undefined
                : sql`(${queuedAt}, ${projectId}, ${sessionId}) >
                    (${after.queuedAt}, ${after.projectId}, ${after.sessionId})`,
              notInArray(projectId, valuesOf(skipProjects)),
            ),
          )
          .orderBy(asc(queuedAt), asc(projectId), asc(sessionId))
          .limit(limit),
      ),
    markErased: (sessions: readonly QueuedSession[]) =>
      Effect.map(
        rows(
          Queued,
          db
            .update(replayErasures)
            .set({ erasedAt: now })
            .where(
              sql`(${projectId}, ${sessionId}, ${replayErasures.generation}) in (
                select value ->> 'projectId', value ->> 'sessionId',
                  value ->> 'generation'
                from json_each(${JSON.stringify(sessions)}))`,
            )
            .returning(queued),
        ),
        (marked) => marked.length,
      ),
    unsweptErasures: (limit: number, landingMs: number) =>
      rows(
        Queued,
        db
          .select(queued)
          .from(replayErasures)
          .where(
            and(
              isNotNull(erasedAt),
              isNull(resweepDoneAt),
              sql`${erasedAt} <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now',
                ${`-${landingMs / 1000} seconds`})`,
            ),
          )
          .orderBy(asc(erasedAt), asc(projectId), asc(sessionId))
          .limit(limit),
      ),
    markReswept: (session: QueuedSession) =>
      Effect.asVoid(
        rows(
          Queued,
          db
            .update(replayErasures)
            .set({ resweepDoneAt: now })
            .where(
              and(
                eq(projectId, session.projectId),
                eq(sessionId, session.sessionId),
                eq(replayErasures.generation, session.generation),
                isNotNull(erasedAt),
              ),
            )
            .returning(queued),
        ),
      ),
  };
};

export const RecordingsD1 = Layer.effect(
  Recordings,
  Effect.map(D1, (database) =>
    Recordings.of({ ...reads(database), ...erasures(database) }),
  ),
);
