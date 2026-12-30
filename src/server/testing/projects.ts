import { Clock, Effect } from "effect";

import { Projects } from "../../projects/projects.ts";
import type { NewProject } from "../../projects/projects.ts";
import { PROJECT_TABLES } from "../../purge/purge.ts";

export const newProject = (
  token: string,
  fields: Partial<NewProject> = {},
): NewProject => ({
  token,
  name: token,
  anonymizeIps: false,
  retentionDays: 30,
  settings: {},
  author: { authorId: "alice", authorEmail: "alice@example.com" },
  starters: [],
  ...fields,
});

export const projectDeletes = (id: number) => [
  ...PROJECT_TABLES.map(
    (table) => `delete from ${table} where project_id = ${id}`,
  ),
  `delete from projects where id = ${id}`,
];

export const stoppedAt = (live: Clock.Clock, second: number): Clock.Clock => {
  const millis = second * 1000;
  const nanos = BigInt(millis) * 1_000_000n;
  return {
    currentTimeMillisUnsafe: () => millis,
    currentTimeMillis: Effect.succeed(millis),
    currentTimeNanosUnsafe: () => nanos,
    currentTimeNanos: Effect.succeed(nanos),
    monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: live.monotonicTimeNanos,
    sleep: (duration) => live.sleep(duration),
  };
};

export const addProject = (
  token: string,
  fields?: Partial<NewProject>,
  second = 0,
) =>
  Effect.gen(function* () {
    const projects = yield* Projects;
    return yield* Effect.clockWith((live) =>
      Effect.provideService(
        projects.create(newProject(token, fields)),
        Clock.Clock,
        stoppedAt(live, second),
      ),
    );
  });

export const EVERY_PROJECT = {
  search: "",
  tags: [],
  anyTag: false,
  limit: 100,
  offset: 0,
};
