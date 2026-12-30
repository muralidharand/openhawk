import { Effect } from "effect";

import { LakeQueryError } from "../../cloud/lake/lake-sql.ts";
import type { OpenedEvents } from "../storage/event-query.contract.ts";
import type { IdentityBuildRow } from "../storage/identity-build.ts";
import type { StreamRecord } from "../storage/stream-record.ts";
import { dataFusionForSqlite } from "./datafusion-sqlite.ts";
import { archiveQuery, issueArchive } from "./issue-archive.ts";
import type { EngineRun } from "./run-on-engine.ts";
import { runOnEngine } from "./run-on-engine.ts";
import { hawkqlSyntax } from "./sql-archive.ts";

export const STAND_IN_PROJECT = 1;

export const openStandIn = (
  records: readonly StreamRecord[],
  builds: readonly IdentityBuildRow[] = [],
  transform: (sql: string) => string = (sql) => sql,
): OpenedEvents => ({
  query: archiveQuery(
    issueArchive(
      records,
      (sql) => transform(dataFusionForSqlite(hawkqlSyntax(sql))),
      builds,
    ),
  ),
  project: STAND_IN_PROJECT,
});

export interface StandInRun extends EngineRun {
  readonly transform?: (sql: string) => string;
}

export const runOnStandIn = (
  text: string,
  records: readonly StreamRecord[],
  options: StandInRun = {},
) =>
  runOnEngine({
    open: Effect.sync(() => openStandIn(records, [], options.transform)),
    cell: (value, base) => {
      if (base === "boolean" && typeof value === "number") {
        return value !== 0;
      }
      return base === "datetime" && typeof value === "string"
        ? value.replace(/\.(?<micros>\d{6})Z$/u, ".$<micros>000Z")
        : value;
    },
  })(text, options).pipe(
    Effect.catchTag("QueryUnavailable", (error) =>
      error.cause instanceof LakeQueryError
        ? Effect.fail(error.cause)
        : Effect.die(error.cause),
    ),
  );
