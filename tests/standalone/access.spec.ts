import { NodeServices } from "@effect/platform-node";
import { Context, Effect, Layer, Schema } from "effect";
import { chromium, Playwright } from "effect-playwright";
import { expect, test } from "effect-playwright/test";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { LAKE_STAND_IN_URL, OPENHAWK_URL } from "../endpoints.ts";
import { poll } from "../openhawk.ts";
import {
  ACCESS_AUD,
  ACCESS_MCP_AUD,
  ADMIN,
  OUTSIDER,
  OWNER,
} from "./endpoints.ts";
import { refusedTokens, signed } from "./signed.ts";

class Browser extends Context.Service<
  Browser,
  { readonly browser: Playwright.Browser }
>()("openhawk/tests/standalone/Browser") {}

const launched = Layer.effect(
  Browser,
  Effect.gen(function* launch() {
    const playwright = yield* Playwright.Playwright;
    return { browser: yield* playwright.launchScoped(chromium) };
  }),
).pipe(Layer.provide(Playwright.layer));

const Platform = Layer.mergeAll(
  FetchHttpClient.layer,
  NodeServices.layer,
  SecureRandom.layerWebCrypto,
);

interface Answer {
  readonly status: number;
  readonly type: string;
  readonly policy: string;
  readonly text: string;
}

const send = Effect.fn("send")(function* send(
  method: "GET" | "POST" | "DELETE",
  path: string,
  headers: Readonly<Record<string, string>> = {},
  body?: unknown,
) {
  const request = HttpClientRequest.make(method)(`${OPENHAWK_URL}${path}`).pipe(
    HttpClientRequest.setHeaders(headers),
  );
  const response = yield* HttpClient.execute(
    body === undefined
      ? request
      : HttpClientRequest.bodyJsonUnsafe(request, body),
  ).pipe(Effect.provideService(HttpClient.TracerPropagationEnabled, false));
  const answer: Answer = {
    status: response.status,
    type: response.headers["content-type"]?.split(";")[0] ?? "",
    policy: response.headers["content-security-policy"] ?? "",
    text: yield* response.text,
  };
  return answer;
});

const viaHeader = (token: string) => ({ "cf-access-jwt-assertion": token });
const viaCookie = (token: string) => ({ cookie: `CF_Authorization=${token}` });

const Refusal = Schema.fromJsonString(
  Schema.Struct({ error: Schema.Literal("unauthenticated") }),
);

const expectRefused = (answer: Answer) =>
  Effect.gen(function* () {
    expect(answer.status).toBe(401);
    yield* Schema.decodeUnknownEffect(Refusal)(answer.text);
  });

const ApiRefusal = Schema.fromJsonString(
  Schema.Struct({ type: Schema.Literal("authentication_error") }),
);

const expectApiRefused = (answer: Answer) =>
  Effect.gen(function* () {
    expect(answer.status).toBe(401);
    yield* Schema.decodeUnknownEffect(ApiRefusal)(answer.text);
  });

const expectPage = (answer: Answer) => {
  expect(answer.status).toBe(200);
  expect(answer.type).toBe("text/html");
  expect(answer.policy).toContain("frame-ancestors 'none'");
};

const Me = Schema.fromJsonString(
  Schema.Struct({
    distinct_id: Schema.String,
    email: Schema.String,
    organization: Schema.Struct({ membership_level: Schema.Int }),
  }),
);

const Created = Schema.fromJsonString(
  Schema.Struct({ id: Schema.Int, api_token: Schema.String }),
);

const temporaryProject = (member: Readonly<Record<string, string>>) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const name = `Standalone ${yield* SecureRandom.SecureRandom.use((random) => random.uuidV4())}`;
      const made = yield* send("POST", "/api/projects/", member, { name });
      expect(made.status).toBe(201);
      return yield* Schema.decodeUnknownEffect(Created)(made.text);
    }),
    ({ id }) =>
      Effect.orDie(
        Effect.map(
          send("DELETE", `/api/projects/${id}/`, member),
          ({ status }) => {
            expect(status).toBe(204);
          },
        ),
      ),
  );

test.describe(() => {
  test.layer(Layer.mergeAll(Platform, launched))((it) => {
    it.effect("refuses a page with no Access token", () =>
      Effect.gen(function* () {
        yield* expectRefused(yield* send("GET", "/"));
      }),
    );

    it.effect("serves a page to an allowed member signed in by Access", () =>
      Effect.gen(function* () {
        expectPage(yield* send("GET", "/", viaHeader(yield* signed(OWNER))));
        expectPage(yield* send("GET", "/", viaCookie(yield* signed(OWNER))));
        expectPage(
          yield* send(
            "GET",
            "/",
            viaHeader(yield* signed("Admin@Example.COM")),
          ),
        );
      }),
    );

    it.effect("refuses every token Access didn't sign for this app", () =>
      Effect.gen(function* () {
        for (const token of [
          ...(yield* refusedTokens(ACCESS_AUD)),
          yield* signed(OWNER, { claims: { aud: [ACCESS_MCP_AUD] } }),
        ]) {
          yield* expectRefused(yield* send("GET", "/", viaHeader(token)));
          yield* expectRefused(yield* send("GET", "/", viaCookie(token)));
        }
      }),
    );

    it.effect(
      "answers the API as the signed-in member, the first listed email as owner",
      () =>
        Effect.gen(function* () {
          const owner = yield* send(
            "GET",
            "/api/users/@me/",
            viaCookie(yield* signed(OWNER)),
          );
          expect(owner.status).toBe(200);
          expect(yield* Schema.decodeUnknownEffect(Me)(owner.text)).toEqual({
            distinct_id: "bcc0bb97-fd73-5e83-826f-0625b92aee6e",
            email: OWNER,
            organization: { membership_level: 15 },
          });
          const admin = yield* send(
            "GET",
            "/api/users/@me/",
            viaCookie(yield* signed(ADMIN)),
          );
          expect(
            (yield* Schema.decodeUnknownEffect(Me)(admin.text)).organization,
          ).toEqual({ membership_level: 8 });
        }),
    );

    it.effect(
      "refuses the API with no key, an outsider, or a cross-site cookie",
      () =>
        Effect.gen(function* () {
          const owner = yield* signed(OWNER);
          yield* expectApiRefused(yield* send("GET", "/api/users/@me/"));
          yield* expectApiRefused(
            yield* send(
              "GET",
              "/api/users/@me/",
              viaCookie(yield* signed(OUTSIDER)),
            ),
          );
          yield* expectApiRefused(
            yield* send("GET", "/api/users/@me/", {
              ...viaCookie(owner),
              origin: "https://elsewhere.example",
            }),
          );
          yield* expectApiRefused(
            yield* send("GET", "/api/users/@me/", {
              ...viaCookie(owner),
              "sec-fetch-site": "cross-site",
            }),
          );
        }),
    );

    it.effect(
      "takes SDK events for a project made by a member, with no Access token",
      () =>
        Effect.gen(function* () {
          const owner = viaCookie(yield* signed(OWNER));
          const project = yield* temporaryProject(owner);
          const distinctId = `standalone-${yield* SecureRandom.SecureRandom.use(
            (random) => random.uuidV4(),
          )}`;
          const captured = yield* send(
            "POST",
            "/i/v0/e/",
            {},
            {
              api_key: project.api_token,
              event: "standalone signed up",
              distinct_id: distinctId,
              properties: {},
            },
          );
          expect(captured.status).toBe(200);
          yield* poll(
            HttpClient.execute(
              HttpClientRequest.get(
                `${LAKE_STAND_IN_URL}/rows?project=${project.id}`,
              ),
            ).pipe(Effect.flatMap((response) => response.text)),
            (rows) => {
              expect(rows).toContain(distinctId);
            },
          );
        }),
    );

    it.effect(
      "opens the project and its settings in a browser signed in by Access",
      () =>
        Effect.gen(function* () {
          const { browser } = yield* Browser;
          const token = yield* signed(OWNER);
          const project = yield* temporaryProject(viaCookie(token));
          const home = `${OPENHAWK_URL}/project/${project.id}`;
          const page = yield* Effect.acquireRelease(
            browser.newPage(),
            (opened) => Effect.ignore(opened.close),
          );
          yield* page.use(async (ui) => {
            const refused = await ui.goto(home);
            expect(refused?.status()).toBe(401);
            await ui.context().addCookies([
              {
                name: "CF_Authorization",
                value: token,
                url: OPENHAWK_URL,
                httpOnly: true,
                sameSite: "Lax",
              },
            ]);
            const opened = await ui.goto(home);
            expect(opened?.status()).toBe(200);
            const yes = ui.getByRole("radio", { name: "Yes, keep using it" });
            await expect(async () => {
              await yes.click();
              await expect(yes).toBeChecked({ timeout: 1000 });
            }).toPass();
            await ui
              .getByRole("button", {
                name: "Keep sending events to PostHog too (optional)",
              })
              .click();
            await expect(
              ui.getByRole("link", { name: "Turn on forwarding" }),
            ).toHaveAttribute(
              "href",
              /how-to-incrementally-migrate\.md#2-forward-to-posthog$/u,
            );
            await expect(ui.getByText("everyapp secret set")).toHaveCount(0);
            await ui.getByRole("link", { name: "Settings" }).first().click();
            await expect(ui.getByText(project.api_token).first()).toBeVisible();
          });
        }),
    );
  });
});
