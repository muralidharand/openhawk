import { NodeServices } from "@effect/platform-node";
import { expect, layer } from "@effect/vitest";
import { Effect, FileSystem, Path } from "effect";

const ALLOWED = [
  "https://posthog.com/docs/api",
  "https://posthog.com/docs/frameworks",
  "https://posthog.com/docs/settings/access-control",
  'const POSTHOG_HOST = "https://us.i.posthog.com";',
];
const HOST = /posthog\.(?:com|dev)\b/iu;
const SDK =
  /^\s*(?:import|export)\b[^;]*?\bfrom\s+["']posthog-(?:js|node)\b|\b(?:require|import)\(\s*["']posthog-(?:js|node)\b/mu;

const shipped = Effect.gen(function* shipped() {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const source = path.join(import.meta.dirname, "..");
  const files = (yield* fs.readDirectory(source, { recursive: true }))
    .filter(
      (file) =>
        /\.(?:ts|tsx|json)$/u.test(file) &&
        !file.endsWith(".test.ts") &&
        !/(?:^|\/)testing\//u.test(file),
    )
    .toSorted();
  return yield* Effect.forEach(files, (file) =>
    Effect.map(fs.readFileString(path.join(source, file)), (text) => ({
      file,
      text,
    })),
  );
});

layer(NodeServices.layer)("PostHog's servers", (it) => {
  it.effect(
    "are named in the shipped source only by links to docs and the setup steps",
    () =>
      Effect.gen(function* test() {
        const files = yield* shipped;
        expect(files.length).toBeGreaterThan(100);
        const named = files.flatMap(({ file, text }) =>
          text.split("\n").flatMap((line, index) => {
            let rest = line;
            for (const allowed of ALLOWED) {
              rest = rest.replaceAll(allowed, "");
            }
            return HOST.test(rest)
              ? [`${file}:${index + 1}: ${line.trim()}`]
              : [];
          }),
        );
        expect(named).toEqual([]);
      }),
  );

  it.effect("are not reached through a bundled PostHog SDK", () =>
    Effect.gen(function* test() {
      expect(
        (yield* shipped)
          .filter(({ text }) => SDK.test(text))
          .map(({ file }) => file),
      ).toEqual([]);
    }),
  );
});
