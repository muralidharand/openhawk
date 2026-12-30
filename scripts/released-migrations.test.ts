import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import {
  compareWithReleases,
  currentMigrations,
  migrationFiles,
  releasedMigrations,
  unsafeChanges,
  unsafeMigrations,
} from "./released-migrations.ts";

const RELEASES = {
  "v0.1.0": { "pg/2026_init": "a", "sqlite/2026_init": "b" },
  "v0.2.0": { "pg/2027_people": "c" },
};
const CURRENT = {
  "pg/2026_init": "a",
  "pg/2027_people": "c",
  "sqlite/2026_init": "b",
};
const FINE = { changed: [], tooEarly: [], unreleased: [] };

describe("released migrations", () => {
  it.effect("are never edited, and new ones come after them", () =>
    Effect.gen(function* () {
      const { changed, tooEarly } = compareWithReleases(
        yield* releasedMigrations,
        yield* currentMigrations,
      );
      expect(
        changed,
        "Installs already ran these. Undo the edit and run `pnpm db:generate` to add a new migration.",
      ).toEqual([]);
      expect(
        tooEarly,
        "These are dated before a released migration, so some installs can't update. Delete them and run `pnpm db:generate` again.",
      ).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keep the previous version working", () =>
    Effect.gen(function* () {
      expect(
        unsafeMigrations(yield* releasedMigrations, yield* migrationFiles),
        "An update changes the database before it replaces the code, so these could break the version that is still running. See docs/development/README.md.",
      ).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.each([
    "DROP TABLE `people`;",
    "DROP INDEX `people_email`;",
    'ALTER TABLE "people" DROP COLUMN "email";',
    "ALTER TABLE `people` RENAME COLUMN `email` TO `mail`;",
    'ALTER TABLE "people" ALTER COLUMN "email" SET NOT NULL;',
    'ALTER TABLE "people" ALTER COLUMN "age" SET DATA TYPE text;',
    'ALTER TABLE "people" ALTER COLUMN "age" DROP DEFAULT;',
    'ALTER TABLE "people" ADD COLUMN "email" text NOT NULL;',
    "ALTER TABLE `people` ADD `email` text NOT NULL;",
    'ALTER TABLE "people" ADD COLUMN "default" text NOT NULL;',
    'ALTER TABLE "people" ALTER COLUMN "age" SET DEFAULT NULL;',
    'ALTER TABLE "people" ADD COLUMN "email" text, DROP COLUMN "age";',
    'ALTER TABLE "people" ADD CONSTRAINT "adult" CHECK ("age" > 17);',
    "CREATE UNIQUE INDEX `people_email` ON `people` (`email`);",
    "DELETE FROM people;",
    "SELECT 1;--> statement-breakpoint DROP TABLE people;",
    "-- everyapp:contract v0.9.0\nDROP TABLE people;",
  ])("may not do this: %s", (sql) => {
    expect(unsafeChanges(sql, ["v0.1.0"])).toHaveLength(1);
  });

  it.each([
    "CREATE INDEX people_email ON people (email);",
    "ALTER TABLE `people` ADD `email` text;",
    'ALTER TABLE "people" ADD COLUMN "age" integer DEFAULT 0 NOT NULL;',
    'ALTER TABLE "people" ALTER COLUMN "email" DROP NOT NULL;',
    "UPDATE people SET age = 1 WHERE age IS NULL;",
    "-- DROP TABLE people\nSELECT 1;",
    'CREATE TABLE "teams" (\n\t"id" text NOT NULL\n);\n--> statement-breakpoint\nCREATE UNIQUE INDEX "teams_id" ON "teams" ("id");--> statement-breakpoint\nALTER TABLE "teams" ADD CONSTRAINT "teams_owner" FOREIGN KEY ("id") REFERENCES "people"("id");',
    "-- everyapp:contract v0.1.0\nDROP TABLE people;",
  ])("may do this: %s", (sql) => {
    expect(unsafeChanges(sql, ["v0.1.0"])).toEqual([]);
  });

  it("can't call a change safe since the release that makes it", () => {
    const sql = "-- everyapp:contract v0.2.0\nDROP TABLE people;";
    const files = { "pg/2026_init": "DROP TABLE old;", "pg/2027_people": sql };
    expect(unsafeMigrations(RELEASES, files)).toEqual([
      "pg/2027_people: DROP TABLE people",
    ]);
  });

  it("show a migration listed in a release but dated before an older one", () => {
    const releases = { ...RELEASES, "v0.3.0": { "pg/2026_later": "d" } };
    expect(
      compareWithReleases(releases, { ...CURRENT, "pg/2026_later": "d" }),
    ).toEqual({ ...FINE, tooEarly: ["pg/2026_later"] });
  });

  it("are compared in version order, however the releases are listed", () => {
    const releases = {
      "v0.10.0": { "pg/2028_later": "d" },
      "v0.2.0": RELEASES["v0.2.0"],
      "v0.1.0": RELEASES["v0.1.0"],
    };
    expect(
      compareWithReleases(releases, { ...CURRENT, "pg/2028_later": "d" }),
    ).toEqual(FINE);
  });

  it.each([
    ["nothing", CURRENT, FINE],
    [
      "an edit",
      { ...CURRENT, "pg/2026_init": "edited" },
      { ...FINE, changed: ["pg/2026_init"] },
    ],
    [
      "a deletion",
      { "pg/2026_init": "a", "pg/2027_people": "c" },
      { ...FINE, changed: ["sqlite/2026_init"] },
    ],
    [
      "a later migration",
      { ...CURRENT, "sqlite/2026_later": "d" },
      { ...FINE, unreleased: ["sqlite/2026_later"] },
    ],
    [
      "a migration dated before a released one",
      { ...CURRENT, "pg/2026_later": "d" },
      { ...FINE, tooEarly: ["pg/2026_later"], unreleased: ["pg/2026_later"] },
    ],
  ])("compared with the current ones show %s", (_name, current, expected) => {
    expect(compareWithReleases(RELEASES, current)).toEqual(expected);
  });
});
