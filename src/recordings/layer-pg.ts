import { Effect, Layer, Schema } from "effect";
import { SqlSchema } from "effect/sql";

import { Sql } from "../db/pg.ts";
import { onClock } from "../event-counts/layer-pg-clock.ts";
import { sessionsJson } from "../server/storage/replay-erasures.ts";
import type { QueuedSession } from "../server/storage/replay-erasures.ts";
import type { Bucket } from "../shared/dashboard-ranges.ts";
import { findPage, notDeleted, recordingColumns } from "./layer-pg-page.ts";
import {
  DayCount,
  RecordingRow,
  Recordings,
  RecordingSummary,
} from "./recordings.ts";
import type { PendingPage, RecordingDays } from "./recordings.ts";

const summaryColumns = (sql: Sql) => sql`
  count(*)::int as blocks,
  coalesce(sum(click_count), 0)::int as "clickCount",
  coalesce(sum(keypress_count), 0)::int as "keypressCount",
  coalesce(sum(mouse_activity_count), 0)::int as "mouseActivityCount",
  coalesce(sum(console_log_count), 0)::int as "consoleLogCount",
  coalesce(sum(console_warn_count), 0)::int as "consoleWarnCount",
  coalesce(sum(console_error_count), 0)::int as "consoleErrorCount",
  coalesce(sum(active_milliseconds), 0)::float8 as "activeMilliseconds",
  coalesce(sum(event_count), 0)::float8 as "eventCount",
  coalesce(sum(size), 0)::float8 as "totalSize",
  (array_agg(first_url order by start_time, uuid)
    filter (where first_url is not null))[1] as "firstUrl",
  (array_agg(snapshot_source order by start_time, uuid))[1]
    as "snapshotSource",
  (array_agg(snapshot_library order by start_time, uuid))[1]
    as "snapshotLibrary"
`;

const FORMATS: Readonly<Record<Bucket, string>> = {
  day: "YYYY-MM-DD",
  hour: 'YYYY-MM-DD"T"HH24:00:00"Z"',
  minute: 'YYYY-MM-DD"T"HH24:MI:00"Z"',
};

const reads = (sql: Sql) => ({
  get: (projectId: number, session: string) =>
    SqlSchema.findOneOption({
      Request: Schema.Void,
      Result: RecordingRow,
      execute: () => sql`
        select ${recordingColumns(sql)}
        from session_recordings r
        where r.project_id = ${projectId} and r.session_id = ${session}
          and ${notDeleted(sql)}
      `,
    })(),
  page: findPage(sql),
  summaries: (projectId: number, sessions: readonly string[]) =>
    sessions.length === 0
      ? Effect.succeed([])
      : SqlSchema.findAll({
          Request: Schema.Array(Schema.String),
          Result: RecordingSummary,
          execute: (ids) => sql`
            select session_id as "sessionId", ${summaryColumns(sql)}
            from session_recording_blocks
            where project_id = ${projectId} and session_id in ${sql.in(ids)}
            group by session_id
          `,
        })(sessions),
  blockKeys: (projectId: number, session: string) =>
    Effect.map(
      SqlSchema.findAll({
        Request: Schema.Void,
        Result: Schema.Struct({ key: Schema.String }),
        execute: () => sql`
          select object_key as key from session_recording_blocks
          where project_id = ${projectId} and session_id = ${session}
          order by object_key collate "C"
        `,
      })(),
      (rows) => rows.map(({ key }) => key),
    ),
  perDay: (
    projectId: number,
    { since, until, clock, bucket }: RecordingDays,
    page: { readonly limit: number; readonly offset: number },
  ) =>
    SqlSchema.findAll({
      Request: Schema.Void,
      Result: DayCount,
      execute: () => sql`
        select to_char((${onClock(sql, sql`first_timestamp`, clock)}) at time zone 'UTC', ${FORMATS[bucket]}::text) as day, count(*)::int as value
        from session_recordings r
        where r.project_id = ${projectId}
          and ${notDeleted(sql)}
          and r.expires_at >= now()
          and r.first_timestamp >= ${since}::timestamptz
          ${until === undefined ? sql`` : sql`and r.first_timestamp <= ${until}::timestamptz`}
        group by day order by day limit ${page.limit} offset ${page.offset}
      `,
    })(),
  keptSessions: (projectId: number, sessions: readonly string[]) =>
    sessions.length === 0
      ? Effect.succeed(new Map<string, number | null>())
      : Effect.map(
          SqlSchema.findAll({
            Request: Schema.Void,
            Result: Schema.Struct({
              sessionId: Schema.String,
              erased: Schema.NullOr(Schema.Finite),
            }),
            execute: () => sql`
              select r.session_id as "sessionId",
                case when e.project_id is not null then
                  (select count(*) from unnest(e.retired_through) t
                    where t < r.first_received_at)::int
                end as erased
              from session_recordings r
              left join basin_erasure e
                on e.project_id = r.project_id and e.distinct_id = r.distinct_id
                and e.profile_generation > 0
                and r.first_received_at
                  <= e.retired_through[cardinality(e.retired_through)]
              where r.project_id = ${projectId}
                and r.session_id in (select jsonb_array_elements_text(${JSON.stringify(sessions)}::jsonb))
                and ${notDeleted(sql)}
            `,
          })(),
          (rows) => new Map(rows.map((row) => [row.sessionId, row.erased])),
        ),
  expired: (projectId: number, now: string, limit: number) =>
    Effect.map(
      SqlSchema.findAll({
        Request: Schema.Void,
        Result: Schema.Struct({ sessionId: Schema.String }),
        execute: () => sql`
          select session_id as "sessionId"
          from session_recordings
          where project_id = ${projectId} and expires_at < ${now}::timestamptz
          order by expires_at, session_id collate "C"
          limit ${limit}
        `,
      })(),
      (rows) => rows.map(({ sessionId }) => sessionId),
    ),
});

const Queued = Schema.Struct({
  projectId: Schema.FiniteFromString,
  sessionId: Schema.String,
  generation: Schema.Finite,
});

const erasures = (sql: Sql) => ({
  pendingErasures: ({ limit, after, skipProjects }: PendingPage) =>
    SqlSchema.findAll({
      Request: Schema.Void,
      Result: Schema.Struct({ ...Queued.fields, queuedAt: Schema.String }),
      execute: () => sql`
        select project_id::text as "projectId", session_id as "sessionId",
          generation, queued_at::text as "queuedAt"
        from replay_erasures
        where erased_at is null
          ${
            after === undefined
              ? sql``
              : sql`and (queued_at, project_id, session_id) > (
                  ${after.queuedAt}::timestamptz, ${after.projectId},
                  ${after.sessionId})`
          }
          ${
            skipProjects.length === 0
              ? sql``
              : sql`and project_id not in (
                  select jsonb_array_elements_text(${JSON.stringify(skipProjects)}::jsonb)::bigint)`
          }
        order by queued_at, project_id, session_id
        limit ${limit}
      `,
    })(),
  markErased: (sessions: readonly QueuedSession[]) =>
    sessions.length === 0
      ? Effect.succeed(0)
      : Effect.map(
          sql`
            update replay_erasures set erased_at = now()
            from jsonb_to_recordset(${sessionsJson(sessions)}::jsonb)
              as done(project_id bigint, session_id text, generation integer)
            where replay_erasures.project_id = done.project_id
              and replay_erasures.session_id = done.session_id
              and replay_erasures.generation = done.generation
            returning 1
          `,
          (marked) => marked.length,
        ),
  unsweptErasures: (limit: number, landingMs: number) =>
    SqlSchema.findAll({
      Request: Schema.Void,
      Result: Queued,
      execute: () => sql`
        select project_id::text as "projectId", session_id as "sessionId",
          generation
        from replay_erasures
        where erased_at is not null and resweep_done_at is null
          and erased_at <= now() - make_interval(secs => ${landingMs / 1000})
        order by erased_at, project_id, session_id
        limit ${limit}
      `,
    })(),
  markReswept: (session: QueuedSession) =>
    Effect.asVoid(sql`
      update replay_erasures set resweep_done_at = now()
      where project_id = ${session.projectId} and session_id = ${session.sessionId}
        and generation = ${session.generation} and erased_at is not null
    `),
});

export const RecordingsPg = Layer.effect(
  Recordings,
  Effect.map(Sql, (sql) => Recordings.of({ ...reads(sql), ...erasures(sql) })),
);
