import { Effect } from "effect";

import { pipelineEventStream } from "../../stacks/cloudflare/event-stream.ts";
import type { CaptureSymbols } from "../storage/pipeline-sink.ts";
import { pipelineEventSink } from "../storage/pipeline-sink.ts";
import type { ReplayStore } from "../storage/replay-store.ts";
import type { StreamRecord } from "../storage/stream-record.ts";
import * as databases from "./databases.ts";
import { TestDatabase } from "./databases.ts";
import { dataFusionForSqlite } from "./datafusion-sqlite.ts";
import { foldRows } from "./fold-records.ts";
import { withIssueArchive } from "./issue-archive.ts";
import { resetSentRows, sentRows } from "./projected-stream.ts";
import { hawkqlSyntax } from "./sql-archive.ts";
import { freshTokens } from "./token-cache.ts";

export const foldedApi = (
  replays: ReplayStore["Service"],
  symbols?: CaptureSymbols,
  pagesBefore = 0,
) =>
  Effect.gen(function* () {
    const { layer } = yield* TestDatabase;
    resetSentRows();
    let pages = pagesBefore;
    const waiting: StreamRecord[] = [];
    const sink = pipelineEventSink(
      { database: layer, tokens: freshTokens() },
      pipelineEventStream({
        send: async (batch) => {
          waiting.push(...structuredClone(batch));
        },
      }),
      replays,
      symbols,
    );
    const foldPage = (rows: readonly StreamRecord[]) =>
      Effect.suspend(() => {
        sentRows.push(...rows);
        pages += 1;
        return foldRows(pages === 1 ? null : pages - 1, pages, rows);
      });
    const arrived = Effect.sync(() => waiting.splice(0));
    return {
      call: (
        path: string,
        sent: Parameters<typeof databases.call>[1] = {},
        resources: Parameters<typeof databases.call>[2] = {},
      ) =>
        withIssueArchive(
          databases.call(path, sent, { sink, replays, ...resources }),
          (sql) => dataFusionForSqlite(hawkqlSyntax(sql)),
        ),
      arrived,
      foldPage,
      fold: Effect.flatMap(arrived, foldPage),
    };
  });
