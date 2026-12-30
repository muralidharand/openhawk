import { Context, Effect, Schema } from "effect";

import { EventCounts } from "../../event-counts/event-counts.ts";
import { Groups } from "../../groups/groups.ts";
import { LakeScope } from "../../lake-scope/lake-scope.ts";
import type { Lane } from "../../query-slots/query-slots.ts";
import { ApiError } from "../api/errors.ts";
import { atCapacity, SQL_ANSWERS } from "../api/lake-answers.ts";
import { inLakeSlot } from "../api/query-slots.ts";
import { readEvents } from "../storage/basin-reader.ts";
import type { QueryRows } from "../storage/event-query.ts";
import { EventQuery } from "../storage/event-query.ts";
import { RESPONSE_BYTES } from "./admission.ts";
import {
  CACHE_LIMITS,
  ResultCache,
  cacheKey,
  cached,
  rowBytes,
} from "./cache.ts";
import type { CompileEnv, Compiled, Tier } from "./compile/index.ts";
import { compile, EMPTY_LAYOUT, propertyNames } from "./compile/index.ts";
import { outputNames } from "./compile/select-parts.ts";
import { decoded, traced } from "./config.ts";
import type { HawkQLError } from "./errors.ts";
import { internal as internalError, invalidQuery } from "./errors.ts";
import type { QueryFilters } from "./filters.ts";
import { filtersPlaceholder } from "./filters.ts";
import { personKeysOf, withPersonIds } from "./person-ids.ts";
import type { Engine } from "./printer.ts";
import { propertyTypesOf, weekStartOf } from "./project-settings.ts";
import { packedRows } from "./read-packed.ts";
import { inTimezone } from "./result-times.ts";
import { resultType } from "./result-types.ts";
import type { QueryValues } from "./values.ts";

export interface HawkQLResult {
  readonly columns: readonly string[];
  readonly types: readonly string[];
  readonly results: readonly (readonly unknown[])[];
  readonly truncated: boolean;
}

const SYNTAX: ReadonlySet<string> = new Set([
  "bad_escape",
  "bad_number",
  "empty_query",
  "forbidden_semicolon",
  "syntax_error",
  "unclosed_comment",
  "unclosed_quote",
  "unexpected_character",
]);

const INVALID: ReadonlySet<string> = new Set([
  "ambiguous_field",
  "duplicate_alias",
  "unknown_field",
  "unknown_function",
  "unknown_table",
  "wrong_arity",
]);

const publicCode = (code: string) => {
  if (SYNTAX.has(code)) {
    return "hogql_syntax_error";
  }
  return INVALID.has(code) ? "hogql_query_error" : code;
};

const rejected = (error: HawkQLError) => {
  const code = publicCode(error.code);
  return new ApiError({
    status: error.status,
    type:
      error.status === 400 || error.status === 422
        ? "validation_error"
        : "server_error",
    code,
    ...(code.startsWith("hogql_") ? {} : { attr: "query" }),
    detail:
      error.position === undefined
        ? error.message
        : `${error.message} (line ${error.position.line}, column ${error.position.column})`,
    ...(error.cause === undefined ? {} : { cause: error.cause }),
  });
};

export const groupLayoutOf = (projectId: number) =>
  Effect.gen(function* () {
    const groups = yield* Groups;
    const groupTypes: (string | undefined)[] = [];
    for (const type of yield* groups.types(projectId)) {
      groupTypes[type.groupTypeIndex] = type.groupType;
    }
    const groupReassignments = yield* groups.reassignments(projectId);
    return { groupTypes, groupReassignments };
  });

interface CompileRequest {
  readonly engine: Engine;
  readonly projectId: number;
  readonly text: string;
  readonly tier: Tier;
  readonly defaultLimit: number;
  readonly offset: number;
  readonly personalKey: boolean;
  readonly timezone: string;
  readonly now: string;
  readonly filters: QueryFilters | null | undefined;
  readonly values: QueryValues | undefined;
}

const compiledFor = ({
  engine,
  projectId,
  text,
  tier,
  defaultLimit,
  offset,
  personalKey,
  timezone,
  now,
  filters,
  values,
}: CompileRequest) =>
  Effect.gen(function* () {
    const params = new Map([
      ["filters", filtersPlaceholder(filters, { now, timezone })],
    ]);
    const names = yield* Effect.fromResult(
      propertyNames(text, { values, params }),
    );
    const [groups, propertyTypes, weekStart] = yield* Effect.all(
      [
        groupLayoutOf(projectId),
        propertyTypesOf(projectId, names),
        weekStartOf(projectId),
      ],
      { concurrency: 2 },
    );
    const env: CompileEnv = {
      engine,
      projectId,
      tier,
      timezone,
      weekStart,
      now,
      layout: { ...EMPTY_LAYOUT, ...groups, propertyTypes },
      defaultLimit,
      offset,
      personalKey,
      params,
      values,
    };
    const compiled = yield* Effect.fromResult(compile(text, env));
    if (compiled.personIds.length === 0) {
      return compiled;
    }
    const personKeys = yield* personKeysOf(projectId, compiled.personIds);
    return yield* Effect.fromResult(compile(text, { ...env, personKeys }));
  }).pipe(
    Effect.catchTag("HawkQLError", (error) => Effect.fail(rejected(error))),
  );

const asId = (value: unknown): number | undefined => {
  if (value === null || value === undefined) {
    return undefined;
  }
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : Number.NaN;
};

const scopedRow = (
  projectId: number,
  row: Readonly<Record<string, unknown>>,
): boolean => {
  const low = asId(row["_p0"]);
  const high = asId(row["_p1"]);
  const count = Number(row["_n"] ?? Number.NaN);
  if (!Number.isFinite(count)) {
    return false;
  }
  if (low === undefined && high === undefined) {
    return count === 0;
  }
  return low === projectId && high === projectId;
};

const atCap = (rows: number, { maxRows }: Engine) =>
  maxRows !== undefined && rows >= Number(maxRows);

const unionTooLarge = ({ maxRows }: Engine) =>
  invalidQuery(
    "limit_too_large",
    `A UNION ALL can return fewer than ${maxRows} rows; lower its SELECTs' LIMITs.`,
  );

const NO_ROWS: QueryRows = { columns: [], types: [], rows: [] };

export const projectProblem = (
  projectId: number,
  compiled: Compiled,
  data: QueryRows,
): "missing" | "foreign" | undefined => {
  if (data.rows.length === 0) {
    return undefined;
  }
  for (const column of [
    ...compiled.columns.map(({ internal }) => internal),
    "_p0",
    "_p1",
    "_n",
  ]) {
    if (!data.columns.includes(column)) {
      return "missing";
    }
  }
  return data.rows.every((row) => scopedRow(projectId, row))
    ? undefined
    : "foreign";
};

export const shapedRows = (
  compiled: Compiled,
  data: QueryRows,
  engine: Engine,
): HawkQLResult => {
  const kept = compiled.probe ? data.rows.slice(0, compiled.limit) : data.rows;
  const truncated =
    compiled.probe &&
    (data.rows.length > compiled.limit ||
      (atCap(compiled.limit, engine) && atCap(data.rows.length, engine)));
  return {
    columns: outputNames(compiled.columns),
    types: compiled.columns.map(
      ({ internal }) => data.types[data.columns.indexOf(internal)] ?? "unknown",
    ),
    results: kept.map((row) =>
      compiled.columns.map(({ internal }) => row[internal] ?? null),
    ),
    truncated,
  };
};

const shapeOf = (
  projectId: number,
  compiled: Compiled,
  data: QueryRows,
  engine: Engine,
) =>
  compiled.pack === undefined
    ? Effect.succeed(shapedRows(compiled, data, engine))
    : Effect.mapError(
        packedRows(projectId, compiled.pack, data.rows),
        (error) => rejected(error),
      );

const readScoped = (projectId: number, compiled: Compiled) =>
  Effect.gen(function* () {
    const { engine } = yield* EventQuery;
    if (
      compiled.limit === 0 &&
      !compiled.probe &&
      compiled.pack === undefined
    ) {
      return shapedRows(compiled, NO_ROWS, engine);
    }
    const data = yield* readEvents(projectId, compiled.sql, {
      scope: "openhawk_scoped_events",
      range: compiled.range,
      perReference: compiled.perReference,
      early: compiled.early,
      maxBytes: RESPONSE_BYTES,
    }).pipe(Effect.catchTags(SQL_ANSWERS), Effect.withSpan("hawkql.scope"));
    const problem = projectProblem(projectId, compiled, data);
    if (problem !== undefined) {
      return yield* atCapacity(
        "The query result failed the project check",
        internalError(`project ${projectId}: ${problem}`),
      );
    }
    if (compiled.mustFit === true && atCap(data.rows.length, engine)) {
      return yield* rejected(unionTooLarge(engine));
    }
    const shaped = yield* decoded(() =>
      shapeOf(projectId, compiled, data, engine),
    );
    const results = yield* withPersonIds(projectId, compiled, shaped.results);
    return { ...shaped, results };
  });

const readSlotted = (projectId: number, lane: Lane, compiled: Compiled) =>
  inLakeSlot(projectId, lane, readScoped(projectId, compiled));

type ReadFailure = Effect.Error<ReturnType<typeof readSlotted>>;

const decodeResult = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      columns: Schema.Array(Schema.String),
      types: Schema.Array(Schema.String),
      results: Schema.Array(Schema.Array(Schema.Unknown)),
      truncated: Schema.Boolean,
    }),
  ),
);
export const freshQueryCache = () =>
  new ResultCache<HawkQLResult, ReadFailure>(
    CACHE_LIMITS,
    (value) => new TextEncoder().encode(JSON.stringify(value)),
    (data) => decodeResult(new TextDecoder().decode(data)),
    rowBytes,
  );

export const QueryCache = Context.Reference<
  ResultCache<HawkQLResult, ReadFailure>
>("openhawk/hawkql/QueryCache", { defaultValue: freshQueryCache });

const DAY_LENGTH = 10;

const keyedSql = (sql: string, now: string) =>
  sql
    .replaceAll(`'${now}'`, "{now}")
    .replaceAll(`'${now.slice(0, DAY_LENGTH)}'`, "{today}");

export const lakeProblem = (
  { sql, early, perReference }: Compiled,
  { check }: Engine,
): string | undefined => {
  const scopes = perReference?.scopes.map((scope) => scope.name) ?? [];
  return [
    check?.(sql, []),
    early && check?.(early.sql, []),
    perReference && check?.(perReference.sql, scopes),
    perReference?.early && check?.(perReference.early.sql, scopes),
  ].find((problem) => problem !== undefined);
};

const lakeChecked = (compiled: Compiled, engine: Engine) =>
  lakeProblem(compiled, engine) === undefined
    ? Effect.void
    : Effect.fail(
        atCapacity(
          "The SQL query could not be checked",
          internalError("the lake checker refused the compiled SQL"),
        ),
      );

const requestNow = () => new Date().toISOString().replace("Z", "000Z");

// Callers authorize before calling, so every cache hit is behind a fresh project check.
export const runHawkQL = (
  projectId: number,
  text: string,
  options: {
    readonly tier: Tier;
    readonly defaultLimit: number;
    readonly offset: number;
    readonly personalKey: boolean;
    readonly timezone: string;
    readonly lane: Lane;
    readonly filters: QueryFilters | null | undefined;
    readonly values: QueryValues | undefined;
  },
) =>
  Effect.gen(function* () {
    const { tier } = options;
    const { engine } = yield* EventQuery;
    const now = requestNow();
    const compiled = yield* compiledFor({
      engine,
      projectId,
      text,
      now,
      ...options,
    }).pipe(Effect.withSpan("hawkql.compile"));
    yield* lakeChecked(compiled, engine);
    const key = yield* cacheKey({
      projectId,
      tier,
      query: keyedSql(compiled.sql, now),
      parameters: {
        perReference:
          compiled.perReference === undefined
            ? null
            : keyedSql(compiled.perReference.sql, now),
        today: now.slice(0, DAY_LENGTH),
        columns: outputNames(compiled.columns),
        probe: compiled.probe,
        limit: compiled.limit,
        mustFit: compiled.mustFit ?? false,
        pack: compiled.pack ?? null,
        values: options.values ?? null,
      },
      events: yield* (yield* EventCounts).inRange(projectId, compiled.range),
      facts: yield* (yield* LakeScope).keyFacts(projectId),
    });
    const result = yield* cached(
      yield* QueryCache,
      key,
      readSlotted(projectId, options.lane, compiled),
    );
    const { columns } = compiled.pack ?? compiled;
    const types = columns.map(({ ty }) => ty);
    return {
      ...result,
      results: inTimezone(types, result.results, options.timezone),
      types: types.map((type) => resultType(type, options.timezone)),
      page: compiled.page,
      now,
    };
  }).pipe(traced);
