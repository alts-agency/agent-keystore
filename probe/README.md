# The app-side check

Keystore stores a **recipe** with a secret: the request that proves the value works, with `{value}` where the value
goes and no value in it. Any app Worker that holds the secret can run that recipe against its own binding and report
the verdict — so a check is not frozen at handover, and no value ever leaves Cloudflare.

## Wiring an app

Copy `probe.ts` into the Worker (for example `src/keystore-probe.ts`) and route one path:

```ts
import { handleProbe, scheduled } from './keystore-probe'

export default {
  async fetch(request, env) {
    return (await handleProbe(request, env)) ?? app(request, env)
  },
  async scheduled(_event, env) {
    await scheduled(env)
  },
}
```

Bindings on that Worker:

| Name | What |
|---|---|
| `KEYSTORE_BASE` | The console's address, e.g. `https://keystore.example.com`. |
| `KEYSTORE_APP_TOKEN` | A token minted under **Tokens** with this app selected. It can only read this app's recipes and report evidence — no values, no other app. |
| `ENVIRONMENT` | `prod`, `uat` or `dev`: which Worker this is. Each one reads its own binding. |

The token is a secret binding (`wrangler secret put KEYSTORE_APP_TOKEN`). It is also the route's own key, so the
check cannot be triggered by anyone who does not already have it.

## Running it

```
curl -X POST https://shop-api.example.com/__keystore/test -H "authorization: Bearer $KEYSTORE_APP_TOKEN"
```

or leave the cron trigger in `wrangler.jsonc`:

```jsonc
"triggers": { "crons": ["0 */6 * * *"] }
```

The answer is a count and a state per secret, never a value:

```json
{"checked":2,"results":[{"name":"OPENAI_API_KEY","env":"prod","state":"works","detail":"the service accepted it (200)"}]}
```

Each verdict is posted to Keystore's `/api/app/evidence`; the console shows it on the environment and rolls the
secret's own verdict up as the worst environment (any `refused` wins, and only all-`works` reads as works).

## What it will not do

- Hide a value that a recipe puts in its URL (Telegram's bot token is part of the address): keep request tracing and URL logging off on a Worker that runs the probe.

- Read a value back to Keystore or to the console: Keystore has no route that accepts a value from this direction.
- Test another app's secret: the token is scoped to one app, and the recipes route only answers for it.
- Retry a `refused` answer: the recipe is fixed until the window (or the console's recipe) changes it, because a
  different request would need a different value or a different endpoint, and that is a human decision.
