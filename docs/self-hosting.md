# Self-hosting OpenHawk

## 1. Get what you need

- Node 24.22 or newer.
- A Cloudflare account on the Workers Paid plan, with a domain on Cloudflare DNS and R2 turned on.
- A Cloudflare API token. [This link fills in its permissions](https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=%5B%7B%22key%22%3A%225bc3f8b21c554832afc660159ab75fa4%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22c1fde68c7bcc44588cbb6ddbc16d6480%22%2C%22type%22%3A%22read%22%7D%2C%7B%22key%22%3A%227cf72faf220841aabcfdfab81c43c4f6%22%2C%22type%22%3A%22read%22%7D%2C%7B%22key%22%3A%2209b2857d1c31407795e75e3fed8617a1%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22e34111af393449539859485aa5ddd5bd%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22f7f0eda5697f475c90846e879bab8666%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22d229766a2f7f4d299f20eaa8c9b1fde9%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22f45430d92e2b4a6cb9f94f2594c141b8%22%2C%22type%22%3A%22read%22%7D%2C%7B%22key%22%3A%22bf7481a1826f439697cb59a20b22293e%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22e086da7e2179491d91ee5f35b3ca210a%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%221e13c5124ca64b72b1969a67e8829049%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22bfe0d8686a584fa680f4c53b5eb0de6d%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%224755a26eedb94da69e1066d98aa820be%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%2228f4b596e7d643029c524985477ae49a%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22c8fed203ed3043cba015a93ad1616f1f%22%2C%22type%22%3A%22read%22%7D%5D&name=OpenHawk). Choose your domain, then create it.

Set the token and your account ID in your terminal:

```bash
export CLOUDFLARE_API_TOKEN=<token>
export CLOUDFLARE_ACCOUNT_ID=<account ID>
```

## 2. Install OpenHawk

For more than 5 million events a month, [install it with PlanetScale](self-hosting-with-planetscale.md) instead.

```bash
npm install -g everyapp
everyapp setup --domain apps.yourcompany.com
everyapp install https://github.com/every-app/openhawk
```

Say yes when it asks to allow a key. Cloudflare Pipelines needs it to save your events.

If the install stops with an error, run it again, then run `everyapp access on` so that your events can get in.

## 3. Send your first event

Open OpenHawk at the address that the install printed. If your app already uses PostHog, read [what changes when you switch](how-to-incrementally-migrate.md#things-to-know), then select **Yes, keep using it** on the dashboard and follow the steps there.

Otherwise, the dashboard shows this code with your token and address filled in. Install `posthog-js`, then add the code to your app where it starts in the browser, not on the server:

```js
import posthog from "posthog-js";

posthog.init("<api_token>", {
  api_host: "<your OpenHawk address>",
  defaults: "2025-11-30",
});
```

To record sessions, turn on **Session recording** on the **Recordings** page. OpenHawk keeps each recording for 30 days.

Events take about 2 minutes to show. Right after an install, allow up to 20 minutes. Once your first event shows, add OpenHawk to your servers too.

To let Claude, Codex or Cursor use your data, [connect an AI client](ai-clients.md).

## Update

```bash
everyapp install https://github.com/every-app/openhawk
```

Say yes if it asks to allow the key again.

[Database size, backups and deleting OpenHawk](maintenance.md)
