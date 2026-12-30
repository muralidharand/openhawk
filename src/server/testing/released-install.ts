import { NodeServices } from "@effect/platform-node";
import { PgClient } from "@effect/sql-pg";
import {
  ConfigProvider,
  Context,
  Effect,
  FileSystem,
  Layer,
  Path,
  Redacted,
  Schema,
  identity,
} from "effect";

import { releasedMigrations } from "../../../scripts/released-migrations.ts";
import {
  PostgresDatabase,
  TestDatabase,
  d1TestDatabase,
  emptyD1,
  migrationsIn,
} from "./databases.ts";
import { testDatabaseLayer, testDatabaseUrl } from "./test-database.ts";

export const RELEASE = "v0.1.0";

const TABLES = {
  pg: "select tablename as name from pg_tables where schemaname = 'public'",
  sqlite: `select name from sqlite_master where type = 'table'
    and name not like '%cf_%' and name not like 'sqlite_%'`,
} as const;

const decodeTables = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ name: Schema.String })),
);
const decodeCounts = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ count: Schema.FiniteFromString })]),
);

type Run = (
  statements: readonly string[],
) => Effect.Effect<readonly unknown[], unknown>;

const rowsPerTable = Effect.fn("rowsPerTable")(function* (
  dialect: "pg" | "sqlite",
  run: Run,
) {
  const counts: Record<string, number> = {};
  for (const { name } of yield* decodeTables(yield* run([TABLES[dialect]]))) {
    const [{ count }] = yield* decodeCounts(
      yield* run([`select cast(count(*) as text) as count from "${name}"`]),
    );
    counts[name] = count;
  }
  return counts;
});

export class Update extends Context.Service<
  Update,
  {
    readonly before: Readonly<Record<string, number>>;
    readonly after: Readonly<Record<string, number>>;
  }
>()("openhawk/testing/Update") {}

const updateFromRelease = Effect.fn("updateFromRelease")(function* (
  dialect: "pg" | "sqlite",
  run: Run,
  together: (updates: Effect.Effect<unknown, unknown>) => typeof updates,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const released = (yield* releasedMigrations)[RELEASE] ?? {};
  const migrations = yield* migrationsIn(dialect);
  const apply = (inRelease: boolean) =>
    together(
      Effect.forEach(
        migrations.filter(
          ({ name }) => `${dialect}/${name}` in released === inRelease,
        ),
        ({ statements }) => run(statements),
      ),
    );
  yield* apply(true);
  const data = yield* fs.readFileString(
    path.join(
      import.meta.dirname,
      `../../../drizzle/releases/${RELEASE}.${dialect}.sql`,
    ),
  );
  yield* run(data.trim().split(/(?<=;)\n/u));
  const before = yield* rowsPerTable(dialect, run);
  yield* apply(false);
  return Update.of({ before, after: yield* rowsPerTable(dialect, run) });
}, Effect.provide(NodeServices.layer));

const UpdatedD1 = Layer.unwrap(
  Effect.gen(function* () {
    const db = yield* emptyD1;
    const update = yield* updateFromRelease(
      "sqlite",
      (statements) =>
        Effect.map(
          Effect.tryPromise(() =>
            db.batch(statements.map((statement) => db.prepare(statement))),
          ),
          (answers) => answers.at(-1)?.results ?? [],
        ),
      identity,
    );
    return Layer.merge(
      Layer.succeed(Update, update),
      Layer.effect(TestDatabase, d1TestDatabase(db)),
    );
  }),
);

const ownDatabase = Effect.gen(function* () {
  const url = new URL(Redacted.value(yield* testDatabaseUrl));
  const name = `${url.pathname.slice(1)}_update_${crypto.randomUUID().slice(0, 8)}`;
  const sql = yield* PgClient.PgClient;
  yield* Effect.acquireRelease(sql.unsafe(`create database "${name}"`), () =>
    Effect.orDie(sql.unsafe(`drop database "${name}" with (force)`)),
  );
  url.pathname = `/${name}`;
  return Redacted.make(url.href);
});

const UpdatedPostgres = Layer.unwrap(
  Effect.map(ownDatabase, (url) =>
    Layer.effect(
      Update,
      Effect.flatMap(PgClient.PgClient, (sql) =>
        updateFromRelease(
          "pg",
          (statements) =>
            Effect.map(
              Effect.forEach(statements, (statement) => sql.unsafe(statement)),
              (answers) => answers.at(-1) ?? [],
            ),
          (updates) => sql.withTransaction(updates),
        ),
      ),
    ).pipe(
      Layer.merge(PostgresDatabase),
      Layer.provide(PgClient.layer({ url, maxConnections: 4 })),
    ),
  ),
).pipe(
  Layer.provide(testDatabaseLayer(1)),
  Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv())),
);

export const UPDATED = { d1: UpdatedD1, postgres: UpdatedPostgres } as const;
