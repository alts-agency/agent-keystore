# How Keystore works

There are two ways to run it.

- **On your own computer,** with `npm start`. Each key is a plain file in your keys folder. It goes to Cloudflare only when you press `Push to Cloudflare`.
- **On your own Cloudflare account,** as a console that Cloudflare Access guards. There the keys lie in Cloudflare's Secrets Store, and Keystore keeps a name, a shortened form and a fingerprint for each one.

## Run it here

You need Node.js 22.12 or newer and git, and no Cloudflare account. In the folder you cloned:

```
npm start
```

The first start installs the packages, makes the local list and builds the console, and needs the internet for that. When it says
`Keystore is open at http://localhost:5173`, open that address. A later start does only what is missing and changes nothing that
is there. Ctrl+C ends it.

Then give this text to your agent. Home shows it too, while there is no key:

```
Read http://localhost:5173/agent. When you need an API key, ask me for it there and use it with the Keystore command, so it never shows up in our chat.
```

What the agent reads there is the file `AGENT-INSTRUCTIONS.md` of this folder: how it asks you for a key, and how it uses the key
without seeing it. You paste the key into the card that opens on Home.

It is reached from this computer only, and has no sign-in. If port 5173 is taken, it says so and stops. It is made for Windows and
Linux; on a Mac nobody has tried it yet.

A key you save is a file, `prod/<name>.local` or `dev/<name>.local`, in the folder `keys` of your home folder, or in the folder that
`KEYSTORE_KEYS` names. The key lies in a plain file, any program of your own account can read it, and Keystore stops accidents,
not an agent that sets out to read it. When you save a key of Resend, OpenAI, Anthropic or GitHub, Keystore tries it once at that
provider, and a key of any other says `Not tested`.

When a Cloudflare Worker needs the key, open the key on Home and press `Push to Cloudflare`: sign in there, pick the Worker, and it has
the key as a secret. You need no Cloudflare account until then, and the Worker must have been deployed once. For another Worker the
same button may read `Push again`. `wrangler` keeps the sign-in; Keystore holds it only while it reads the names of the Workers, and
never stores, shows or logs it.

To change a key, open it on Home and press `Replace the key`: it offers the file and the Workers the key was pushed to. A file in another
keys folder than the one in use stays as it is, and the page names it. To remove a key from Keystore, delete its file: the key leaves
the list the next time Home is opened. A Worker it was pushed to still has it, until you delete the secret at Cloudflare.

### Work on Keystore itself

`npm run dev` starts a development server at the same address, with a list of its own and a stand-in for Cloudflare. It needs
no Cloudflare account either.

1. If there is no `wrangler.jsonc`, copy `wrangler.example.jsonc` to that name. Its placeholders are fine for local work.
2. Make a file `.dev.vars` beside it with the line `ENVIRONMENT=development`. Without it the Worker runs as production and
   refuses you. A second line, `DEV_USER=you@example.com`, changes the name you are signed in as (default `you@localhost`).
   Git ignores this file.
3. Then, with Corepack (`npm install -g corepack` where Node did not bring it):

```
corepack pnpm install
corepack pnpm db:migrate              # creates the local D1 tables
npx wrangler d1 execute keystore --local --file worker/seed/demo.sql   # optional demo apps and secrets
npm run dev                           # http://localhost:5173
```

The dev server runs the Vue app and the Worker, with a local D1, inside workerd. You can try a push, a replace and a
delete before anything is deployed. Until a Cloudflare token is configured, pushes land in a local stand-in table and the
line at the top says `Test mode: nothing reaches Cloudflare`.

A new database has no apps, and a secret belongs to an app. Load the demo rows, or [add your first app](#add-your-first-app).

## What the console does

- **Home** — the keys agents ask for, each as a card to paste into, then the same card for each key its provider refused, then a box with the keys that end within 30 days or have ended, each with `Replace`, then a search box and every key as a square
  under its project: green works, red refused, grey not tested. It keeps
  itself up to date while it stays open.
- **A key** — every stored name with its shortened form (`sk-pro••••••Xr7Q`, or `discord.com/••••••LmTz` for a
  webhook), the environments that hold it, its state, and when it was last pushed. Click a row for the record:
  fingerprint, length, the scripts holding it.
- **A new key** — an agent asks for it with its name, app, provider, what it is for and the environment; you paste the value
  on the card. The value becomes a store secret per environment, is bound into that environment's Worker, and the binding is read
  back to prove it landed. Only then is the record saved.
- **Your name and the provider's** — the label is yours and renameable at any time; the binding (`env.OPENAI_API_KEY`)
  is what the Worker reads and cannot be renamed without the value; the provider reference holds whatever the
  provider calls it (often only a last-four or a channel name).
- **Copy to app** — pick another app, a binding name, a label and environments. Cloudflare duplicates the value for
  each environment and binds it there; the copy is independent from then on. No value is read, shown or typed again.
- **Replace** — one card with the box open: the current key's facts, the box to paste into, and the places to save to, already ticked (only the
  refused ones when the provider refused the key somewhere). Nothing is written until you press `Save`; then each place says how it went, and the
  card stays until `Done`. When an agent has asked for the key, its ask stands there instead. The store secret is updated in place, the old
  fingerprint is kept as history, and the old value cannot be shown because Cloudflare does not return values.
- **Delete** — names the exact scripts it will remove the secret from, requires the secret's name typed, deletes it
  in Cloudflare, then checks the name is gone. A key that only Cloudflare holds and whose description says nothing uses it
  is also in a box at the bottom of Home, where `Delete` and `Delete for good` do the same without typing. The record stays as history.
  A key kept in files is deleted only from that box, by the helper program on the laptop, when nothing uses it and every
  place it has is a key file on the desktop that no other key is in. It is in the box while that program answers that it can delete.
- **Projects** — a Worker family (production keeps the plain script name, UAT and Development get `-uat` and `-dev`) or a
  Cloudflare Pages project (production and preview only: Secrets Store cannot bind into Pages, so the value goes into
  the project's own secret variables and takes effect at its next deployment). A Pages secret cannot be copied to
  another app. An agent registers an app itself (`POST /api/agent/apps`); nobody renames or deletes one here.
- **Test at handover** — when that helper program saved a value it ran a check first and sent the verdict with it. The
  row and the detail sheet show `works`, `refused` or `no answer` and its one line of detail.
- **Check again** — the recipe (no value) is stored with the secret, so the app's own Worker can run it against its
  own binding and report a fresh verdict. Give that Worker an app token; `probe/README.md` has the wiring, and the
  verdict is recorded per environment. The console still cannot read the value.
- **Agent tokens** — the keys programs carry. Mint one (shown once, kept as a hash), see its prefix, scope and last use,
  turn it off (asked once more, as there is no way back). An agent token opens `/api/agent` only: add a secret, replace one, list apps, register an app, search keys by
  name, ask for a key, report a key kept in a file, and read an order to delete such a key and report how it ended. It
  cannot start a delete. An app token is scoped to
  one app and opens `/api/app` only: read its recipes, report what its own binding answered.
- **History** — every write, in order, with who asked and whether the name was listed afterwards; and, which is no write, each key
  that the daily look on Cloudflare no longer found where the list says.

## Deploying

Keystore runs on your own Cloudflare account. At the size of one person's console, Workers Free, D1 and Cloudflare Access
(Zero Trust Free, up to 50 users) cost nothing. Secrets Store is in open beta and allows 100 secrets per account, on free
and paid plans. Keystore keeps one store secret for each app and environment, and each one counts toward the 100.

You also need a domain in that account, because the console gets its own hostname. Sign wrangler in with `npx wrangler login`.

1. Copy `wrangler.example.jsonc` to `wrangler.jsonc`. If you already made that copy to run Keystore here, edit it. Put your
   hostname in `routes`. Leave `workers_dev` and `preview_urls` off.
2. `npx wrangler d1 create keystore`, then put the `database_id` it prints into `wrangler.jsonc`.
3. `npx wrangler d1 migrations apply keystore --remote` creates the tables. Run it before the first deploy.
4. `npx wrangler secrets-store store create keystore --remote`, then put the store's id into `CF_STORE_ID`. If your account
   already has a store, `npx wrangler secrets-store store list --remote` shows it; use that id.
5. Set up Cloudflare Access. In Zero Trust, open Access, then Applications, and add a Self-hosted application with your
   hostname and a policy that allows only your email address. Put the application's audience (AUD) tag into `POLICY_AUD`, and
   `https://<team>.cloudflareaccess.com` into `TEAM_DOMAIN`.
6. In Access, also give the paths `/api/agent` and `/api/app` on that hostname a bypass policy. Programs call them, and
   Keystore guards them with its own tokens.
7. `corepack pnpm install`, `corepack pnpm build`, then `npx wrangler deploy`. The build copies your config, so build again
   after every change to `wrangler.jsonc`.
8. `npx wrangler secret put CF_ACCOUNT_ID` (`npx wrangler whoami` shows the id) and `npx wrangler secret put CF_API_TOKEN`.
   The token needs *Workers Scripts: Edit* and *Account Secrets Store: Edit*, plus *Cloudflare Pages: Edit* if you will add
   Pages apps.

Until `CF_ACCOUNT_ID`, `CF_API_TOKEN` and `CF_STORE_ID` are all set, the deployed console opens but **refuses every save, copy
and delete of a key on Cloudflare**. The line at the top says `Not connected to Cloudflare: Keystore saves nothing`, and
each refusal names what is missing: `Keystore is not connected to Cloudflare and saves nothing: its setting CF_API_TOKEN is
missing.` A key an agent asked for can be saved once the setting is there, while its ask is still open. With `CF_MOCK=1` the
deployed console uses the stand-in on purpose: a save is recorded but reaches nothing, and the line at the top says
`Test mode: nothing reaches Cloudflare`.

With `ENVIRONMENT=production` the Worker answers 401 on any human route unless Access's token
(`Cf-Access-Jwt-Assertion`) verifies: signature, issuer, audience and expiry. It never believes the plain email header. If
`POLICY_AUD` or `TEAM_DOMAIN` is empty, nobody gets in. The email inside the token is the only identity Keystore knows.
Keystore has no login of its own and keeps no user table.

Each app reads a store secret asynchronously: `const key = await env.OPENAI_API_KEY.get()`. A Worker that expects a plain
string needs that one-line change. The app's own wrangler config must also list the binding (`secrets_store_secrets`:
binding, store id, secret name), or its next `wrangler deploy` removes it. A deploy that names a store secret that does
not exist fails.

### Add your first app

This is for a hosted Keystore or for `npm run dev`, not for one started with `npm start`.

The console has no button for this. In **Agent tokens**, make an agent token (it is shown once), then register the app with it.
Use your console's address, or `http://localhost:5173` with `npm run dev`. The command is for a bash shell.

```
curl -X POST https://keystore.example.com/api/agent/apps \
  -H "authorization: Bearer $KEYSTORE_TOKEN" -H "content-type: application/json" \
  -d '{"name":"My API","slug":"my-api","kind":"worker","target":"my-api"}'
```

`kind` is `worker` or `pages`, and `target` is the Worker's script name or the Pages project's name. Reload the console to
see the app.

### Optional settings at build time

The console works without this.

| Variable | What it sets |
|---|---|
| `VITE_LAPTOP_URL` | A helper program on your own computer that saves and deletes keys kept in files (default `http://127.0.0.1:47802`). It is not part of this folder. Without it you can still store secrets in Cloudflare; a request for a file key says the laptop cannot be reached when you press Save, and no file key is offered for deleting. The open console tries this address every few seconds and ignores a failure. If you set another address, put it in place of the default one in `public/_headers` too, or the browser blocks it. A Keystore started with `npm start` never calls it. |

## The helper program's door

A helper program on your own computer, which is not part of this folder, cannot sign in to Access, so it carries a token minted under **Agent tokens**. An agent token is a bearer
at `/api/agent/*` and nothing else: `whoami`, `apps`, create an app, create and replace a secret, key requests, and three
more for keys kept in files. `GET /api/agent/keys?q=words` answers with each key's name, app, provider, environments, description
and places, and leaves out the value, its short form, its length and its fingerprint. A place on Cloudflare, and no other, also has
`on_cloudflare`, what Keystore's daily look found there: `there`; `gone`, when the Worker or Pages project does not exist or no longer has
the key's name; or null, when it was never checked or Keystore does not know the key's name there. Keystore corrects nothing by itself: a
place that is `gone` stays in the list, with its warning, until the key is found there again or an agent corrects the list. For a key kept
in files that is one `POST /api/agent/keys/facts` with the right place in `places` and the wrong one in `remove`, each as this list
gives it; the answer's `removed` counts those that went. Only a place that is `gone` can be removed, not the key's last one, and not one
that Keystore itself saves the key to. A key that Keystore saves on Cloudflare cannot be
corrected so: a replace ends its warning, but only while its Worker or Pages project exists. A key new to Keystore says what
it is, in `details`, as `what it is | who reads it | where it was made | expires: date or never | owner: project folder`:
creating a secret, asking for a key that has no description, and reporting a file key not yet recorded are refused
without it. A file report that names its own request may leave it out, and the request's `details` stand in. A request's
`why` is only what the card shows: why the key is needed. `POST /api/agent/keys/facts`
records a file key: where its copies are, their fingerprint, the length, and the recipe that tests it. That recipe has to use
https and contain `{value}`. When the laptop's report of a successful save names its request here and the request is
still open, the request ends as saved. `POST /api/agent/keys/tests` takes what a daily test found, up to 200 reports as
`{ "tests": [ { "app", "key", "env", "fingerprint", "state": "works" | "refused" | "no_answer", "at" } ] }`, and answers
`{ "taken", "left": [ { "app", "key", "env", "reason" } ] }`. It only writes the test of files already recorded, and leaves out
a report of another value, one older than the test held, and a `no_answer` where works or refused is held. After its answer, at most
once in 20 hours, Keystore looks on Cloudflare whether each key's name is still where the list says; that changes nothing in the answer
and nothing on Cloudflare.

When a replace has reached every place a key has, an end date in the fourth part of its description becomes
`not known, replaced <day>`: it was the old key's. Putting the old value back before that is no replace, and the date stays. A
facts report of the new value with the old text does not keep the old date or bring it back. Of `details` that name the old
key's end date everything but that date is stored, so a new file key that ends on the very same day cannot be given it. Other
`details` are stored as sent, and their date stays when the next file is reported.

A key kept in files is deleted by an order. Only the signed-in console makes one (`POST /api/keys/<id>/delete`), for one key
whose every place is a key file on the desktop that no other key is in, and it is open for 5 minutes. The laptop's program reads it with
`GET /api/agent/deletes/<id>`, which answers `{ "id", "open", "app", "key", "places": [ { "kind", "machine", "where_at", "env",
"fingerprint" } ] }`, removes the files, and reports to `POST /api/agent/deletes/<id>/result` with
`{ "gone": [ { "where_at", "env" } ], "error": null | "<one sentence>" }`, answered by `{ "deleted": true | false }`. The key leaves
the list only when nothing of it is left.

An agent token cannot start a delete, rename or delete an app, read the console, mint another token or delete a secret. An app token is narrower still: `/api/app/*` for one app — `whoami`, its recipes, and
an evidence post — and it cannot use the agent door. The Worker hashes both at rest, records the prefix and last use,
and refuses a revoked one. `CF_ACCESS` still owns every human route.

## Letting the app check itself

`probe/probe.ts` is one file to copy into an app Worker. It asks `/api/app/recipes` for that app's recipes (never a
value), reads each secret from its own binding with `await env.NAME.get()`, runs the recipe with `{value}` filled in
memory, and posts the verdict to `/api/app/evidence`. The verdict is kept per environment, and the secret's row shows
the worst one. Trigger it with `POST /__keystore/test` and the app token, or on a cron. See `probe/README.md`.

## Checks

```
cp wrangler.example.jsonc wrangler.jsonc   # only when you have none yet
corepack pnpm test        # run inside workerd with a real D1
corepack pnpm typecheck   # the app and the Worker
corepack pnpm build       # both halves
```

The route checks are the real Worker: a real Request in, a real D1 out, and the mock Cloudflare store standing in
for the account. They cover creating, replacing, deleting, the refusals (duplicate name, bad name, oversize value,
wrong environment, cross-site write, missing Access identity), the byte limit, and the promise that a value never
appears in the database, a reply or the activity log. The Cloudflare client itself is checked against a fake
transport; nothing touches the network.

## Files

| Path | What |
|---|---|
| `computer/` | A computer's own Keystore: its config, its server on 127.0.0.1 and its build. It has no sign-in and is never deployed. |
| `AGENT-INSTRUCTIONS.md` | What an agent reads at `/agent` of a computer's own Keystore, there with the real folder in place of `KEYSTORE_FOLDER`. |
| `scripts/start.mjs` | `npm start`: does what a computer's own Keystore is missing, and opens it. |
| `shared/own.ts` | Which calls a computer's own Keystore answers: its own page and programs of that computer, no page of another site. |
| `worker/requests.ts` | Key requests (agent door and console), keys with their places, the laptop's facts and results (migration 0007). |
| `worker/keylist.ts` | Reading the list of keys: for the console, for one key's page, and the agent door's search (never a value, short form, length, fingerprint or recipe). |
| `worker/keytests.ts` | The daily test's report: what providers said of the values in key files. |
| `worker/deletes.ts` | The order to delete a key kept in files, and the laptop's report of how it ended (migration 0013). |
| `worker/oncloudflare.ts` | The daily look on Cloudflare: is each key's name still on its Worker or Pages project (migration 0014). |
| `worker/failures.ts` | The record of Keystore's own failures, kept 30 days, without a key, a place or a person in it (migration 0015). |
| `worker/index.ts` | The API: bootstrap, create, replace, delete, clone, rename, tokens, and the agent door; decides the real store or the local stand-in. |
| `worker/cloudflare.ts` | The Secrets Store layer (create, patch the value, duplicate, bind into a Worker's settings, unbind, list) and the Pages layer (set, list, remove a project's `secret_text` variable). Cannot read a value. |
| `worker/tokens.ts` | Minting (`ks_` + 48 hex, hashed with SHA-256), the bearer, and the actor a token becomes. |
| `worker/access.ts` | Who is asking, from Cloudflare Access's verified token; same-origin check for writes. |
| `worker/mock.ts` | The D1 stand-in for both layers, used in development without the Cloudflare settings and with `CF_MOCK=1`. |
| `probe/probe.ts` | The app-side half: reads a recipe, runs it against its own binding, reports the verdict. One file, copied into an app Worker. |
| `worker/migrations/` | The schema. `seed/demo.sql` is optional demo rows. |
| `shared/` | The API contract, the short-form rule and the script naming rule, used by both halves. |
| `src/` | The Vue console: one shell, three views (Home, Agent tokens, History), a page for a key and one to replace it, and sheets to delete, copy and make a token. |
| `src/ascii/` | The background: the ASCII wildlife engine from Naveen-io/ascii-animals-newtab (MIT), vendored, with a README saying what is ours. |
| `assets/` | The mark and the lockup; `DESIGN.md` says how they are used. |
