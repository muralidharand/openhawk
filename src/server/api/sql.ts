import { Clock, Effect } from "effect";

import { loadParser } from "../../cloud/sql/check-query.ts";
import { clockOf, UTC_CLOCK } from "../../event-counts/clock.ts";
import { Recordings } from "../../recordings/recordings.ts";
import type { Span } from "../../shared/dashboard-ranges.ts";
import {
  bucketOf,
  hoursBefore,
  hourSpanOf,
  isHours,
} from "../../shared/dashboard-ranges.ts";
import { recordingWindow } from "../../shared/recordings-by-day.ts";
import { RESPONSE_BYTES, withinDeadline } from "../hawkql/admission.ts";
import type { Tier } from "../hawkql/compile/index.ts";
import {
  DEFAULT_ROWS,
  MAX_PAGE_ROWS,
  OFFSET_WITH_PERSONAL_KEY,
} from "../hawkql/compile/index.ts";
import { MICROS, instantOfWall, wallAt } from "../hawkql/compile/timezone.ts";
import { SqlParserWasm } from "../hawkql/config.ts";
import { runHawkQL } from "../hawkql/execute.ts";
import type { QueryFilters } from "../hawkql/filters.ts";
import type { QueryValues } from "../hawkql/values.ts";
import type { ProjectCaller } from "./envelope.ts";
import { ApiError } from "./errors.ts";
import { resultTooLarge } from "./lake-answers.ts";
import { inQuerySlot } from "./query-slots.ts";

const ROW_BYTES = 1_048_576;

type Access = "session" | "personal_key" | "internal";

interface SqlRequest {
  readonly query: string;
  readonly limit?: number | null;
  readonly offset?: number | null;
  readonly filters?: QueryFilters | null;
  readonly values?: QueryValues | null;
}

interface SqlProject {
  readonly projectId: number;
  readonly timezone: string;
}

const lastSpan = (span: Span, timezone: string, now: number) => {
  const bucket = bucketOf(span);
  if (isHours(span)) {
    return {
      since: new Date(hoursBefore(now, span)).toISOString(),
      until: new Date(now).toISOString(),
      clock: UTC_CLOCK,
      bucket,
    };
  }
  const wall = wallAt(timezone, BigInt(now) * 1000n);
  const today = wall - (wall % MICROS.day);
  const since = Number(
    instantOfWall(timezone, today - BigInt(span) * MICROS.day) / 1000n,
  );
  return {
    since: new Date(since).toISOString(),
    clock: clockOf(timezone, since, now),
    bucket,
  };
};

const executeSql = (
  { projectId, timezone }: SqlProject,
  body: SqlRequest,
  tier: Tier,
  access: Access,
) =>
  Effect.gen(function* () {
    const rows = Math.min(body.limit ?? Number(DEFAULT_ROWS), MAX_PAGE_ROWS);
    const offset = body.offset ?? 0;
    const personalKey = access === "personal_key";
    const span = recordingWindow(body.query);
    if (span !== undefined) {
      if (personalKey && offset > 0) {
        return yield* new ApiError({
          status: 400,
          type: "validation_error",
          code: "hogql_query_error",
          attr: "query",
          detail: OFFSET_WITH_PERSONAL_KEY,
        });
      }
      const recordings = yield* Recordings;
      const now = yield* Clock.currentTimeMillis;
      const records = yield* inQuerySlot(
        projectId,
        recordings.perDay(projectId, lastSpan(span, timezone, now), {
          limit: rows + 1,
          offset,
        }),
      );
      return {
        columns: ["day", "value"],
        types: [isHours(span) ? "DateTime('UTC')" : "Date", "Int64"],
        results: records.slice(0, rows).map(({ day, value }) => [day, value]),
        truncated: records.length > rows,
        page: { limit: rows, offset },
        ...(isHours(span) ? { now: new Date(now).toISOString() } : {}),
      };
    }
    yield* loadParser(yield* SqlParserWasm);
    const data = yield* runHawkQL(projectId, body.query, {
      tier,
      defaultLimit: rows,
      offset,
      personalKey,
      timezone,
      lane: access === "session" ? "app" : "api",
      filters: body.filters,
      values: body.values ?? undefined,
    });
    const encoder = new TextEncoder();
    const results = [];
    let size = 0;
    for (const values of data.results) {
      const bytes = encoder.encode(JSON.stringify(values)).length;
      if (bytes > ROW_BYTES) {
        return yield* new ApiError({
          status: 400,
          type: "validation_error",
          code: "query_error",
          attr: "query",
          detail: `A row is larger than ${ROW_BYTES} bytes.`,
        });
      }
      size += bytes + 1;
      if (size > RESPONSE_BYTES) {
        return yield* resultTooLarge(RESPONSE_BYTES);
      }
      results.push(values);
    }
    return {
      columns: data.columns,
      types: data.types,
      results,
      truncated: data.truncated,
      page: data.page,
      ...(hourSpanOf(body.filters?.dateRange?.date_from) === undefined
        ? {}
        : { now: data.now }),
    };
  });

export const runSql = (
  project: SqlProject,
  body: SqlRequest,
  tier: Tier = "user",
  access: Access = "internal",
) => withinDeadline(executeSql(project, body, tier, access));

export const sqlAnswer = (
  query: SqlRequest,
  { caller, projectId, timezone }: ProjectCaller["Service"],
) =>
  Effect.gen(function* () {
    const { columns, types, results, truncated, page, now } = yield* runSql(
      { projectId, timezone },
      query,
      "user",
      caller.key === null ? "session" : "personal_key",
    );
    return {
      columns,
      types: columns.map(
        (column, at) => [column, types[at] ?? "unknown"] as const,
      ),
      results,
      hasMore: page === undefined ? null : truncated,
      limit: page?.limit ?? null,
      offset: page?.offset ?? null,
      query: query.query,
      ...(now === undefined ? {} : { last_refresh: now }),
    };
  });
