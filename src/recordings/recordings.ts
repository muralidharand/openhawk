import { Context, Schema } from "effect";
import type { Effect, Option } from "effect";

import type { FilterFailure, QueryFailure } from "../db/failure.ts";
import type { Clock } from "../event-counts/clock.ts";
import type { PersonPropertyFilter } from "../server/api/person-filter-schema.ts";
import type {
  CursorPosition,
  ORDER_DIRECTIONS,
  RecordingOrder,
} from "../server/api/recording-order.ts";
import { Timestamp } from "../server/api/row-schemas.ts";
import type { QueuedSession } from "../server/storage/replay-erasures.ts";
import type { Bucket } from "../shared/dashboard-ranges.ts";

export const RecordingRow = Schema.Struct({
  sessionId: Schema.String,
  distinctId: Schema.String,
  firstTimestamp: Timestamp,
  lastTimestamp: Timestamp,
  createdAt: Timestamp,
  retentionDays: Schema.Finite,
});
export type RecordingRow = typeof RecordingRow.Type;

export const ListedRow = Schema.Struct({
  ...RecordingRow.fields,
  orderValue: Schema.Union([Schema.Finite, Schema.FiniteFromString]),
  activityScore: Schema.Finite,
});
export type ListedRow = typeof ListedRow.Type;

export const RecordingSummary = Schema.Struct({
  sessionId: Schema.String,
  blocks: Schema.Finite,
  clickCount: Schema.Finite,
  keypressCount: Schema.Finite,
  mouseActivityCount: Schema.Finite,
  consoleLogCount: Schema.Finite,
  consoleWarnCount: Schema.Finite,
  consoleErrorCount: Schema.Finite,
  activeMilliseconds: Schema.Finite,
  eventCount: Schema.Finite,
  totalSize: Schema.Finite,
  firstUrl: Schema.NullOr(Schema.String),
  snapshotSource: Schema.NullOr(Schema.String),
  snapshotLibrary: Schema.NullOr(Schema.String),
});
export type RecordingSummary = typeof RecordingSummary.Type;

export const DayCount = Schema.Struct({
  day: Schema.String,
  value: Schema.Finite,
});

export interface AnyOf {
  readonly personFilters: readonly PersonPropertyFilter[];
  readonly pageFilters: readonly PersonPropertyFilter[];
  readonly sessionIds: readonly string[];
}

export interface RecordingPage {
  readonly projectId: number;
  readonly now: string;
  readonly from: string | null;
  readonly to: string | null;
  readonly personUuid: string | null;
  readonly distinctIds: readonly string[];
  readonly sessionIds: readonly string[];
  readonly personFilters: readonly PersonPropertyFilter[];
  readonly pageFilters: readonly PersonPropertyFilter[];
  readonly anyOf: AnyOf | null;
  readonly order: RecordingOrder;
  readonly direction: (typeof ORDER_DIRECTIONS)[number];
  readonly after: CursorPosition | null;
  readonly limit: number;
  readonly offset: number;
}

export type StoredOrder = "start_time" | "duration" | "recording_ttl";

export const isStoredOrder = (order: RecordingOrder): order is StoredOrder =>
  order === "start_time" || order === "duration" || order === "recording_ttl";

export interface PendingErasure extends QueuedSession {
  readonly queuedAt: string;
}

export interface PendingPage {
  readonly limit: number;
  readonly after: PendingErasure | undefined;
  readonly skipProjects: readonly number[];
}

type Answer<Value> = Effect.Effect<Value, QueryFailure>;

export interface RecordingDays {
  readonly since: string;
  readonly until?: string;
  readonly clock: Clock;
  readonly bucket: Bucket;
}

export class Recordings extends Context.Service<
  Recordings,
  {
    readonly get: (
      projectId: number,
      session: string,
    ) => Answer<Option.Option<RecordingRow>>;
    readonly page: (
      page: RecordingPage,
    ) => Effect.Effect<readonly ListedRow[], QueryFailure | FilterFailure>;
    readonly summaries: (
      projectId: number,
      sessions: readonly string[],
    ) => Answer<readonly RecordingSummary[]>;
    readonly blockKeys: (
      projectId: number,
      session: string,
    ) => Answer<readonly string[]>;
    readonly perDay: (
      projectId: number,
      days: RecordingDays,
      page: { readonly limit: number; readonly offset: number },
    ) => Answer<readonly (typeof DayCount.Type)[]>;
    readonly keptSessions: (
      projectId: number,
      sessions: readonly string[],
    ) => Answer<ReadonlyMap<string, number | null>>;
    readonly expired: (
      projectId: number,
      now: string,
      limit: number,
    ) => Answer<readonly string[]>;
    readonly pendingErasures: (
      page: PendingPage,
    ) => Answer<readonly PendingErasure[]>;
    readonly markErased: (sessions: readonly QueuedSession[]) => Answer<number>;
    readonly unsweptErasures: (
      limit: number,
      landingMs: number,
    ) => Answer<readonly QueuedSession[]>;
    readonly markReswept: (session: QueuedSession) => Answer<void>;
  }
>()("openhawk/Recordings") {}
