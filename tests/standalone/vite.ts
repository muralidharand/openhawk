import { createServer } from "node:http";

import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Layer } from "effect";
import { HttpServer } from "effect/http";
import { createServer as createViteServer } from "vite";

import { D1State } from "../../dev/d1-binding.ts";
import { devWorker } from "../../dev/dev-database.ts";
import { lakeStandIn } from "../../dev/lake-stand-in.ts";
import { d1Fold } from "../../dev/stand-in-fold.ts";
import { WebCryptoLayer } from "../../src/server/lib/crypto.ts";
import { openhawkVite } from "../../vite.config.ts";
import { ACCESS_SETTINGS } from "./endpoints.ts";

const accessBindings = Object.fromEntries(
  Object.entries(ACCESS_SETTINGS).map(([name, value]) => [
    name,
    { type: "text" as const, value },
  ]),
);

const NO_GATEWAY = { GATEWAY_URL: { type: "text" as const, value: "" } };

const d1 = devWorker("d1");

const viteServer = (lakeUrl: string, state: string) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const server = await createViteServer({
        ...openhawkVite({
          config: (loaded) => ({
            ...loaded,
            worker: {
              ...loaded.worker,
              entrypoint: new URL("worker.ts", import.meta.url).pathname,
              ...d1,
              env: { ...d1.env, ...NO_GATEWAY, ...accessBindings },
            },
          }),
          persistState: { path: state },
        }),
        configFile: false,
        define: {
          "import.meta.env.LAKE_STAND_IN_URL": JSON.stringify(lakeUrl),
        },
      });
      return server.listen();
    }),
    (server) => Effect.promise(() => server.close()),
  );

const serve = Effect.scoped(
  Effect.gen(function* () {
    const state = yield* D1State;
    yield* HttpServer.addressFormattedWith((address) =>
      viteServer(address, state),
    );
    return yield* Effect.never;
  }),
);

const standInServer = Layer.unwrap(
  Effect.map(Config.Int("LAKE_STAND_IN_PORT"), (port) =>
    NodeHttpServer.layer(createServer, { port, host: "127.0.0.1" }),
  ),
);

NodeRuntime.runMain(
  serve.pipe(
    Effect.provide(
      Layer.provideMerge(
        lakeStandIn,
        Layer.mergeAll(standInServer, d1Fold, WebCryptoLayer),
      ),
    ),
  ),
);
