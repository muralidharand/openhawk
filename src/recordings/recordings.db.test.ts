import { expect } from "@effect/vitest";
import { DateTime, Effect, Option } from "effect";

import { UTC_CLOCK } from "../event-counts/clock.ts";
import { onEachDatabase, portableSql } from "../server/testing/databases.ts";
import { eraseProfile } from "../server/testing/persons.ts";
import { addProject } from "../server/testing/projects.ts";
import { seedRecording, START } from "../server/testing/recordings.ts";
import { Recordings } from "./recordings.ts";

const HOUR_MS = 3_600_000;

const hoursAgo = (hours: number) =>
  new Date(Date.now() - hours * HOUR_MS).toISOString();

interface Erasure {
  readonly project?: number;
  readonly queued?: string;
  readonly erased?: string;
  readonly generation?: number;
}

const seedErasure = (
  session: string,
  { project = 1, queued = START, erased, generation = 0 }: Erasure = {},
) =>
  portableSql(`insert into replay_erasures
    (project_id, session_id, queued_at, erased_at, generation)
    values (${project}, '${session}', '${queued}',
      ${erased === undefined ? "null" : `'${erased}'`}, ${generation})`);

const at = (day: number) => `2026-12-0${day}T00:00:00.000Z`;

const job = (sessionId: string, generation: number) => ({
  projectId: 1,
  sessionId,
  generation,
});

onEachDatabase("Recordings", (it) => {
  it.effect("reads one recording until it is deleted", () =>
    Effect.gen(function* () {
      const recordings = yield* Recordings;
      yield* addProject("phc_a");
      yield* seedRecording("it's", { distinctId: "é", days: 7 });
      yield* seedRecording("gone");
      yield* seedErasure("gone");
      const found = Option.getOrThrow(yield* recordings.get(1, "it's"));
      expect(found).toMatchObject({
        sessionId: "it's",
        distinctId: "é",
        retentionDays: 7,
      });
      expect(DateTime.formatIso(found.firstTimestamp)).toBe(START);
      expect(yield* recordings.get(1, "gone")).toEqual(Option.none());
      expect(yield* recordings.get(2, "it's")).toEqual(Option.none());
    }),
  );

  it.effect("sums a recording's blocks and lists their keys in order", () =>
    Effect.gen(function* () {
      const recordings = yield* Recordings;
      yield* addProject("phc_a");
      yield* seedRecording("full", {
        blocks: [
          {
            start: "2026-12-10T10:00:09.000Z",
            url: "https://late.test",
            clicks: 2,
            source: "mobile",
          },
          { start: "2026-12-10T10:00:01.000Z", clicks: 1, activeMs: 1500 },
          { start: "2026-12-10T10:00:02.000Z", url: "https://early.test" },
        ],
      });
      yield* seedRecording("empty");
      expect(yield* recordings.summaries(1, ["full", "empty", "no"])).toEqual([
        {
          sessionId: "full",
          blocks: 3,
          clickCount: 3,
          keypressCount: 0,
          mouseActivityCount: 0,
          consoleLogCount: 0,
          consoleWarnCount: 0,
          consoleErrorCount: 0,
          activeMilliseconds: 1500,
          eventCount: 9,
          totalSize: 300,
          firstUrl: "https://early.test",
          snapshotSource: "web",
          snapshotLibrary: "posthog-js",
        },
      ]);
      expect(yield* recordings.summaries(1, [])).toEqual([]);
      expect(yield* recordings.summaries(2, ["full"])).toEqual([]);
      expect(yield* recordings.blockKeys(1, "full")).toEqual([
        "0/full",
        "1/full",
        "2/full",
      ]);
      expect(yield* recordings.blockKeys(1, "empty")).toEqual([]);
    }),
  );

  it.effect("counts recordings by the days of a clock that changes", () =>
    Effect.gen(function* () {
      const recordings = yield* Recordings;
      yield* addProject("phc_a");
      for (const [session, start] of [
        ["summer", "2026-10-31T03:59:59.000Z"],
        ["last summer day", "2026-11-01T04:30:00.000Z"],
        ["winter", "2026-11-02T04:30:00.000Z"],
        ["next day", "2026-11-02T05:00:00.000Z"],
      ] as const) {
        yield* seedRecording(session, { start, days: 3650 });
      }
      const newYork = {
        seconds: -4 * 3600,
        changes: [{ at: "2026-11-01T06:00:00.000Z", seconds: -5 * 3600 }],
      };
      expect(
        yield* recordings.perDay(
          1,
          { since: "2026-10-01T00:00:00.000Z", clock: newYork, bucket: "day" },
          { limit: 10, offset: 0 },
        ),
      ).toEqual([
        { day: "2026-10-30", value: 1 },
        { day: "2026-11-01", value: 2 },
        { day: "2026-11-02", value: 1 },
      ]);
      for (const [bucket, times] of [
        ["hour", ["2026-11-02T04:00:00Z", "2026-11-02T05:00:00Z"]],
        ["minute", ["2026-11-02T04:30:00Z", "2026-11-02T05:00:00Z"]],
      ] as const) {
        expect(
          yield* recordings.perDay(
            1,
            { since: "2026-11-02T00:00:00.000Z", clock: UTC_CLOCK, bucket },
            { limit: 10, offset: 0 },
          ),
        ).toEqual(times.map((day) => ({ day, value: 1 })));
      }
    }),
  );

  it.effect("counts live recordings by day", () =>
    Effect.gen(function* () {
      const recordings = yield* Recordings;
      yield* addProject("phc_a");
      const [today, before, long] = [hoursAgo(1), hoursAgo(49), hoursAgo(241)];
      yield* seedRecording("one", { start: today });
      yield* seedRecording("two", { start: before });
      yield* seedRecording("three", { start: before });
      yield* seedRecording("gone", { start: before });
      yield* seedErasure("gone");
      yield* seedRecording("expired", { start: before, days: 1 });
      yield* seedRecording("early", { start: long });
      const all = { limit: 10, offset: 0 };
      const last = (count: number) => ({
        since: hoursAgo(24 * count),
        clock: UTC_CLOCK,
        bucket: "day" as const,
      });
      const days = [
        { day: before.slice(0, 10), value: 2 },
        { day: today.slice(0, 10), value: 1 },
      ];
      expect(yield* recordings.perDay(1, last(10), all)).toEqual(days);
      expect(yield* recordings.perDay(1, last(11), all)).toHaveLength(3);
      expect(
        yield* recordings.perDay(1, last(10), { limit: 1, offset: 1 }),
      ).toEqual(days.slice(1));
      expect(yield* recordings.perDay(2, last(10), all)).toEqual([]);
    }),
  );

  it.effect(
    "names kept recordings and the retired generation they belong to",
    () =>
      Effect.gen(function* () {
        const recordings = yield* Recordings;
        yield* addProject("phc_a");
        yield* eraseProfile("erased", [
          { through: at(2), key: null },
          { through: at(4), key: null },
        ]);
        const erased = { distinctId: "erased", created: at(9) };
        yield* seedRecording("first", { ...erased, received: at(1) });
        yield* seedRecording("edge", { ...erased, received: at(2) });
        yield* seedRecording("second", { ...erased, received: at(3) });
        yield* seedRecording("now", { ...erased, received: at(5) });
        yield* seedRecording("other", { received: at(1) });
        yield* seedRecording("deleted");
        yield* seedErasure("deleted");
        const sessions = [
          "first",
          "edge",
          "second",
          "now",
          "other",
          "deleted",
          "missing",
        ];
        expect(yield* recordings.keptSessions(1, sessions)).toEqual(
          new Map([
            ["first", 0],
            ["edge", 0],
            ["second", 1],
            ["now", null],
            ["other", null],
          ]),
        );
        expect(yield* recordings.keptSessions(1, [])).toEqual(new Map());
      }),
  );

  it.effect("lists expired recordings, the longest expired first", () =>
    Effect.gen(function* () {
      const recordings = yield* Recordings;
      yield* addProject("phc_a");
      yield* seedRecording("b", { days: 2 });
      yield* seedRecording("B", { days: 2 });
      yield* seedRecording("a", { days: 1 });
      yield* seedRecording("later", { days: 3 });
      const now = "2026-12-13T00:00:00.000Z";
      expect(yield* recordings.expired(1, now, 10)).toEqual(["a", "B", "b"]);
      expect(yield* recordings.expired(1, now, 2)).toEqual(["a", "B"]);
      expect(yield* recordings.expired(2, now, 10)).toEqual([]);
    }),
  );

  it.effect("pages through erasures whose objects are not deleted yet", () =>
    Effect.gen(function* () {
      const recordings = yield* Recordings;
      yield* addProject("phc_a");
      yield* addProject("phc_b");
      yield* seedErasure("b");
      yield* seedErasure("a", { project: 2 });
      yield* seedErasure("a", { generation: 3 });
      yield* seedErasure("first", { queued: "2026-12-01T00:00:00.120Z" });
      yield* seedErasure("done", { erased: START });
      const page = { limit: 2, after: undefined, skipProjects: [] };
      const first = yield* recordings.pendingErasures(page);
      expect(first).toMatchObject([
        { projectId: 1, sessionId: "first", generation: 0 },
        { projectId: 1, sessionId: "a", generation: 3 },
      ]);
      const after = first.at(-1);
      expect(
        yield* recordings.pendingErasures({ ...page, after }),
      ).toMatchObject([
        { projectId: 1, sessionId: "b" },
        { projectId: 2, sessionId: "a" },
      ]);
      expect(
        yield* recordings.pendingErasures({ ...page, skipProjects: [1, 9] }),
      ).toMatchObject([{ projectId: 2, sessionId: "a" }]);
    }),
  );

  it.effect("closes only the generation that was erased", () =>
    Effect.gen(function* () {
      const recordings = yield* Recordings;
      yield* addProject("phc_a");
      yield* seedErasure("42", { generation: 1 });
      yield* seedErasure("reopened", { generation: 2 });
      const jobs = [job("42", 1), job("reopened", 1), job("never", 0)];
      expect(yield* recordings.markErased([])).toBe(0);
      expect(yield* recordings.markErased(jobs)).toBe(1);
      const all = { limit: 9, after: undefined, skipProjects: [] };
      expect(yield* recordings.pendingErasures(all)).toMatchObject([
        { sessionId: "reopened" },
      ]);
      expect(yield* recordings.unsweptErasures(9, HOUR_MS)).toEqual([]);
      expect(yield* recordings.unsweptErasures(9, 0)).toEqual([job("42", 1)]);
    }),
  );

  it.effect("sweeps a closed erasure once its late uploads have landed", () =>
    Effect.gen(function* () {
      const recordings = yield* Recordings;
      yield* addProject("phc_a");
      yield* seedErasure("fresh", { erased: hoursAgo(1) });
      yield* seedErasure("later", { erased: hoursAgo(4) });
      yield* seedErasure("early", { erased: hoursAgo(5), generation: 1 });
      yield* seedErasure("open");
      const early = { projectId: 1, sessionId: "early", generation: 1 };
      const later = { projectId: 1, sessionId: "later", generation: 0 };
      const unswept = (limit: number) =>
        recordings.unsweptErasures(limit, 2 * HOUR_MS);
      expect(yield* unswept(9)).toEqual([early, later]);
      expect(yield* unswept(1)).toEqual([early]);
      yield* recordings.markReswept({ ...early, generation: 0 });
      expect(yield* unswept(1)).toEqual([early]);
      yield* recordings.markReswept(early);
      expect(yield* unswept(9)).toEqual([later]);
    }),
  );
});
