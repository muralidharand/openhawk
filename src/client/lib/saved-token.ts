import { Effect, Function } from "effect";
import { KeyValueStore } from "effect/persistence";

const keyOf = (projectId: number) => `openhawk-saved-token-${projectId}`;

export const savedToken = (
  projectId: number,
): Effect.Effect<string | undefined, never, KeyValueStore.KeyValueStore> =>
  KeyValueStore.KeyValueStore.use((store) => store.get(keyOf(projectId))).pipe(
    Effect.orElseSucceed(Function.constUndefined),
  );

export const rememberSavedToken = (
  projectId: number,
  token: string,
): Effect.Effect<void, never, KeyValueStore.KeyValueStore> =>
  KeyValueStore.KeyValueStore.use((store) =>
    store.set(keyOf(projectId), token),
  ).pipe(Effect.ignore);
