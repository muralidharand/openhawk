# How to migrate from PostHog incrementally

Run OpenHawk next to PostHog first, then switch when you're ready. OpenHawk forwards your events and recordings to PostHog, and keeps its own copy.

## 1. Use your PostHog token

Do steps 1 and 2 of [Self-hosting OpenHawk](self-hosting.md), then open OpenHawk's **Dashboard**. Select **Yes, keep using it**, paste your PostHog project token and select **Save token**.

If you use session replay, turn on **Session recording** on the **Recordings** page too. If you changed privacy settings on PostHog's website, [set them again first](#things-to-know).

## 2. Forward to PostHog

Run this and enter your PostHog host, such as `https://us.i.posthog.com`:

```bash
everyapp secret set FORWARD_TO --app openhawk
```

Without EveryApp, [add `FORWARD_TO` to `.env.standalone`](self-hosting-without-everyapp.md#change-a-setting) instead.

The setting covers every project on your install.

## 3. Point your app at OpenHawk

Change the host. Your token stays the same:

```diff
 posthog.init("phc_<your PostHog token>", {
-  api_host: "https://us.i.posthog.com",
+  api_host: "https://openhawk.apps.yourcompany.com",
+  ui_host: "https://us.posthog.com",
   defaults: "2025-11-30",
 });
```

On a server, change `host`:

```diff
 const posthog = new PostHog("phc_<your PostHog token>", {
-  host: "https://us.i.posthog.com",
+  host: "https://openhawk.apps.yourcompany.com",
 });
```

Your events and recordings now go to both, and your app still gets PostHog's responses.

## 4. Switch to OpenHawk

Remove your feature flags from your app, then stop forwarding:

```bash
everyapp secret unset FORWARD_TO --app openhawk
```

Without EveryApp, [remove `FORWARD_TO` from `.env.standalone`](self-hosting-without-everyapp.md#change-a-setting) instead.

## Things to know

- **Feature flags, surveys and other features that [OpenHawk doesn't have](api.md#differences-from-posthog)** stop working when you switch.
- **Privacy settings from PostHog's website,** such as allowed domains, don't carry over. To hide text in recordings, add `session_recording: { maskTextSelector: "*" }` to `posthog.init`. To discard IP addresses, send `{"anonymize_ips": true}` with `PATCH /api/projects/<your project ID>/`.
- **If your server uses a personal API key (`phx_`) for flags,** replace it with a project secret key (`phs_`) while you forward. OpenHawk never sends personal API keys to PostHog.
- **If you send email with `posthog-node`,** set `appHost: "https://us.posthog.com"`.
- **Source maps** go to both. Set `deleteAfterUpload: false` in PostHog's build plugin, then upload them to OpenHawk with a key that has the **Source map upload** preset:

  ```bash
  HOG_HOST=https://openhawk.apps.yourcompany.com HOG_PROJECT_ID=<your project ID> HOG_PERSONAL_API_KEY=<your API key> \
  npx hog error-tracking upload ./dist --kind js --delete-after
  ```

- **Deleting a person** in PostHog doesn't delete them in OpenHawk. [Delete them there too](api.md#deleting-people).
