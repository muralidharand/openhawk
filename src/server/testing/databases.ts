import { NodeServices } from "@effect/platform-node";
import { PgClient } from "@effect/sql-pg";
import { describe, layer } from "@effect/vitest";
import type { Vitest } from "@effect/vitest";
import {
  ConfigProvider,
  Context,
  Effect,
  FileSystem,
  Layer,
  Path,
  Semaphore,
} from "effect";
import { Miniflare } from "miniflare";

import { d1Database, postgresDatabase } from "../../db/database.ts";
import type { DatabaseLayer, DatabaseModules } from "../../db/database.ts";
import { FoldD1 } from "../../fold/layer-d1.ts";
import { WebCryptoLayer } from "../lib/crypto.ts";
import * as app from "./app.ts";
import { testDatabaseLayer } from "./test-database.ts";

const D1_TEST_MS = 60_000;

export class TestDatabase extends Context.Service<
  TestDatabase,
  {
    readonly dialect: "d1" | "postgres";
    readonly layer: DatabaseLayer;
    readonly empty: Effect.Effect<void>;
    readonly run: (statement: string) => Effect.Effect<readonly unknown[]>;
  }
>()("openhawk/testing/TestDatabase") {}

export const PostgresDatabase = Layer.effect(
  TestDatabase,
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const empty = sql`do $$ begin
        execute (select 'truncate ' || string_agg(format('%I', tablename), ', ')
          || ' restart identity cascade' from pg_tables
          where schemaname = 'public' and tablename <> 'basin_receipt_window');
      end $$`.pipe(Effect.orDie, Effect.asVoid);
    yield* Effect.addFinalizer(() => empty);
    return TestDatabase.of({
      dialect: "postgres",
      layer: postgresDatabase(Layer.succeed(PgClient.PgClient, sql)),
      run: (statement) => Effect.orDie(sql.unsafe(statement)),
      empty,
    });
  }),
);

export const Postgres = PostgresDatabase.pipe(
  Layer.provide(testDatabaseLayer(8)),
  Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv())),
  Layer.orDie,
);

export const migrationsIn = Effect.fn("migrationsIn")(function* (
  dialect: "pg" | "sqlite",
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = path.join(import.meta.dirname, "../../../drizzle", dialect);
  const names = (yield* fs.readDirectory(folder)).toSorted();
  return yield* Effect.forEach(names, (name) =>
    Effect.map(
      fs.readFileString(path.join(folder, name, "migration.sql")),
      (file) => ({ name, statements: file.split("--> statement-breakpoint") }),
    ),
  );
}, Effect.provide(NodeServices.layer));

export const emptyD1 = Effect.gen(function* () {
  const worker = yield* Effect.acquireRelease(
    Effect.sync(
      () =>
        new Miniflare({
          workers: [
            {
              config: {
                name: "",
                compatibilityDate: "2026-12-01",
                manifest: {
                  mainModule: "worker.mjs",
                  modulesRoot: "/",
                  modules: {
                    "worker.mjs": {
                      type: "esm",
                      contents: "export default {}",
                    },
                  },
                },
                env: { DB: { type: "d1", id: "DB" } },
              },
            },
          ],
        }),
    ),
    (running) => Effect.promise(() => running.dispose()),
  );
  return yield* Effect.promise(() => worker.getD1Database("DB"));
});

export const migratedD1 = Effect.gen(function* () {
  const db = yield* emptyD1;
  const statements = (yield* migrationsIn("sqlite")).flatMap(
    (migration) => migration.statements,
  );
  yield* Effect.promise(() =>
    db.batch(statements.map((statement) => db.prepare(statement))),
  );
  return db;
});

export const failingD1 = (messages: readonly (string | undefined)[]) =>
  Effect.map(migratedD1, (db) => {
    const seen = { statements: 0, sent: Array.of<string>() };
    const failing = new Proxy(db, {
      get: (target, key): unknown =>
        key === "prepare"
          ? (statement: string) => {
              const message = messages[seen.statements];
              seen.statements += 1;
              seen.sent.push(statement);
              if (message !== undefined) {
                throw new Error(message);
              }
              return target.prepare(statement);
            }
          : Reflect.get(target, key),
    });
    const database = d1Database(failing, FoldD1(Semaphore.makeUnsafe(1)));
    return { database, db, seen };
  });

export const watchedD1 = (afterBatch: (batches: number) => Promise<void>) =>
  Effect.map(migratedD1, (db) => {
    const seen = { batches: 0, rowsWritten: 0 };
    const watched = new Proxy(db, {
      get: (target, key): unknown =>
        key === "batch"
          ? async (...sent: Parameters<typeof db.batch>) => {
              const answers = await target.batch(...sent);
              seen.batches += 1;
              for (const { meta } of answers) {
                seen.rowsWritten += meta.rows_written;
              }
              await afterBatch(seen.batches);
              return answers;
            }
          : Reflect.get(target, key),
    });
    const database = d1Database(watched, FoldD1(Semaphore.makeUnsafe(1)));
    return { database, db, seen };
  });

export const d1TestDatabase = (
  db: Effect.Success<typeof emptyD1>,
): Effect.Effect<TestDatabase["Service"]> =>
  Effect.gen(function* () {
    const { results } = yield* Effect.promise(() =>
      db
        .prepare(
          `select name from sqlite_master where type = 'table'
            and name not like '%cf_%' and name not like 'sqlite_%'
            and name <> 'basin_receipt_window'
            order by name = 'retired_tokens'`,
        )
        .all<{ name: string }>(),
    );
    return TestDatabase.of({
      dialect: "d1",
      layer: d1Database(db, FoldD1(Semaphore.makeUnsafe(1))),
      run: (statement) =>
        Effect.map(
          Effect.promise(() => db.prepare(statement).all()),
          (answer) => answer.results,
        ),
      empty: Effect.asVoid(
        Effect.promise(() =>
          db.batch(
            [
              "pragma defer_foreign_keys = on",
              ...results.map(({ name }) => `delete from "${name}"`),
              "delete from sqlite_sequence",
            ].map((statement) => db.prepare(statement)),
          ),
        ),
      ),
    });
  });

export const D1 = Layer.effect(
  TestDatabase,
  Effect.flatMap(migratedD1, d1TestDatabase),
).pipe(Layer.orDie);

type Services =
  | DatabaseModules
  | Layer.Success<typeof WebCryptoLayer>
  | TestDatabase
  | app.TestApp;

export const servicesOn = <Provided, Failure, Needed>(
  database: Layer.Layer<Provided | TestDatabase, Failure, Needed>,
) =>
  Layer.unwrap(Effect.map(TestDatabase, (current) => current.layer)).pipe(
    Layer.provideMerge(database),
    Layer.merge(Layer.merge(app.testApp, WebCryptoLayer)),
    Layer.orDie,
  );

const DATABASES = {
  postgres: [Postgres, {}],
  d1: [D1, { timeout: D1_TEST_MS }],
} as const;

export const onDatabases =
  (names: readonly (keyof typeof DATABASES)[]) =>
  (module: string, cases: (it: Vitest.MethodsNonLive<Services>) => void) => {
    for (const name of names) {
      const [database, options] = DATABASES[name];
      describe(`${module} on ${name}`, options, () => {
        layer(servicesOn(database), { excludeTestServices: true })((suite) => {
          suite.layer(
            Layer.effectDiscard(
              Effect.flatMap(TestDatabase, (current) => current.empty),
            ),
            { buildPerTest: true },
          )(cases);
        });
      });
    }
  };

export const onEachDatabase = onDatabases(["postgres", "d1"]);

export const call = (
  path: string,
  sent: app.Sent,
  resources: Partial<Omit<app.TestResources, "database">>,
) =>
  Effect.flatMap(TestDatabase, (current) =>
    app.call(path, sent, { ...resources, database: current.layer }),
  );

export const portableSql = (statement: string) =>
  Effect.flatMap(TestDatabase, (current) => current.run(statement));

export const dialectSql = (
  statements: Readonly<Record<TestDatabase["Service"]["dialect"], string>>,
) =>
  Effect.flatMap(TestDatabase, (current) =>
    current.run(statements[current.dialect]),
  );
