# Developing OpenHawk

You need Node 24 and pnpm 10.34.5. `pnpm dev` makes a local D1 database, so there is no database to set up. Raw events stay in memory until you stop it.

The tests also need a local Postgres 18 database, because OpenHawk runs on both. Put its URL in `.env.local`. The database's name must contain `test` as a separate word, and its user must be allowed to create databases.

```bash
TEST_DATABASE_URL=postgresql://localhost/openhawk_test
```

```bash
pnpm install
pnpm dev
```

Open [OpenHawk](http://openhawk.localhost:8787).

Run `pnpm db:migrate` before the first tests, and again when a migration is added. Before the first browser tests, run `pnpm exec playwright install chromium`.

To develop on Postgres instead, make a second database, add its URL to `.env.local` and run `pnpm db:migrate`. That command also needs `TEST_DATABASE_URL`:

```bash
DEV_DATABASE=postgres
CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=postgresql://localhost/openhawk
```

| Command         | Purpose                                       |
| --------------- | --------------------------------------------- |
| `pnpm dev`      | Local gateway and app                         |
| `pnpm check`    | Format, type, lint, knip and unit test checks |
| `pnpm test:db`  | Database tests, on Postgres and D1            |
| `pnpm test:e2e` | Browser tests, on Postgres and then on D1     |

## Changing the database

Installs keep their data when they update, so never edit or delete a released migration. Change the tables, then run `pnpm db:generate` to add a new one.

An update changes the database before it replaces the code, so the previous version must keep working. Only add tables, indexes that aren't unique, and columns that are optional or have a default.

To drop, rename or tighten something, first release a version that works either way. In a later release, put `-- everyapp:contract <that version>` in the migration. That version must be in `drizzle/releases/migrations.json`: if it had no migrations, add it as `"v0.2.0": {}`. Someone who skips that version may see errors until their update finishes.

`pnpm check` fails if a migration breaks these rules. `pnpm test:db` updates a v0.1.0 install that has data, and checks that nothing is lost.

`pnpm release:pack` stops if the release has a new migration that isn't in `drizzle/releases/migrations.json` yet. It prints the lines to add.
