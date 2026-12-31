# Keystore: instructions for an agent

Keystore keeps API keys on this computer. You ask for a key, the person pastes it into Keystore, and you use it with a command
that never shows it to you.

- Two things only the person does: paste a key, and sign in at Cloudflare. Do neither for them, and never ask for a key in the chat.
- Never open, print, copy, search or delete a key file. The command in step 5 is the only way to use a key.
- Never press for the person: no button in Keystore, not in a browser and not by a call that does not stand here.

The key lies in a plain file, any program of your own account can read it, and Keystore stops accidents, not an agent that sets
out to read it.

The calls below are for bash and work from any folder. On Windows use Git's bash (`C:/Program Files/Git/bin/bash.exe`): the
`bash` of PowerShell is another one. They are for a key `resend` of a project `newsletter`: put in your own key and project.

## 1. Start Keystore when it does not answer

Keystore answers at http://localhost:5173. When it does not, start it. `KEYSTORE_FOLDER` is the folder you cloned. When the person gave
you only its GitHub address, clone that with `git clone` first, into a folder that stays. It needs git and Node.js 22.12 or newer.

Keys are saved in the folder `keys` of the home folder. To use another one, set `KEYSTORE_KEYS` to its full path for the start and for
every command of step 5. When a `keys` folder with files is there already, Keystore neither lists nor overwrites the files that it did
not save itself.

```bash
cd "KEYSTORE_FOLDER" && npm start
```

It is ready when it says `Keystore is open at http://localhost:5173`; the first start takes a minute or more. It runs until it is
ended, so keep it running in the background, or ask the person to start it in a terminal. When it stops with another sentence,
for example that the port is taken, tell the person that sentence. Do not start it at another port.

Once it is ready, open it in the person's browser, and tell them the address, http://localhost:5173. On Linux:

```bash
setsid -f xdg-open http://localhost:5173 </dev/null >/dev/null 2>&1
```

On Windows:

```bash
powershell -NoProfile -Command 'Start-Process http://localhost:5173'
```

When no browser opens, that is no error: the person opens the address themselves.

To end a Keystore that you started in the background, run the command for this computer. It ends only the Keystore at this address.
Never end one that you did not start. On Linux:

```bash
curl -s http://localhost:5173/agent | grep -q '^# Keystore: ' && kill $(ss -Hltnp 'src 127.0.0.1:5173' | grep -o 'pid=[0-9]*' | cut -d= -f2)
```

On Windows:

```bash
curl -s http://localhost:5173/agent | grep -q '^# Keystore: ' && powershell -NoProfile -Command 'Stop-Process -Force -Id (Get-NetTCPConnection -State Listen -LocalAddress 127.0.0.1 -LocalPort 5173).OwningProcess'
```

## 2. Look whether the key is there

```bash
curl -s "http://localhost:5173/api/agent/keys?q=resend"
```

Each key found has its `name`, its project (`app`), its environments (`envs`), what it is (`what`) and where it is (`places`), never
its value. A place with `"kind":"worker"` is a Cloudflare Worker that the key was pushed to: `where_at` is the Worker's name.

The work needs a key of one environment: `prod` for live work, `dev` to develop and to try something. Look whether the `envs` of the key
hold it before you use the key.

- No key fits: ask for it, step 3. If a Worker of your project already has this key of that same `env` from before, it still has the
  old one: once the new key is saved, tell the person to push it, step 6.
- Your project has it for that environment: use it, step 5.
- Another project has it: use it, step 5, if it is meant for this work too. Else ask for a key under another name, such as
  `resend-shop`. Under the same name it could not be saved.
- The key you would use has only the other environment: run the command of step 5 for the one that the work needs all the same, as the
  list does not show a file that the person put there by hand. Only when it says that there is no such file, ask for the key, step 3,
  with the `env` that the work needs, for the project that the list names and under the same name. The key it has stays as it is, and so
  does a Worker that has it, unless the person wants another key there, step 6.

## 3. Ask for the key

```bash
curl -s http://localhost:5173/api/agent/requests -H "content-type: application/json" --data-binary @- <<'JSON'
{
  "app": "newsletter",
  "key": "resend",
  "env": "prod",
  "where": "file",
  "why": "To send the weekly newsletter.",
  "details": "Resend key for the weekly newsletter | the newsletter script reads it | resend.com | never | newsletter",
  "provider": "resend",
  "provider_page": "https://resend.com/api-keys",
  "steps": ["Press Create API key", "Copy the key"],
  "asked_by": { "agent": "your own name" }
}
JSON
```

- `app` is the project: lowercase letters, digits and hyphens, a letter first. A new one is added with the ask.
  When the project's folder and its script have different names, take the folder's name, also as the fifth part of `details`.
- `key` is letters, digits, dots, hyphens and underscores.
- `env` is `prod` for the live key and `dev` for one to develop with.
- `where` is where the key is kept: always `file` here, a file in the keys folder of this computer.
- `why` is what the person reads: at most 140 characters.
- `details` has five parts, at most 300 characters together: what it is, who reads it, where it was made, when it expires, and the
  project's folder name without spaces. The fourth is `never`, a date such as `3 Mar 2027`, or `not known, asked 3 Mar 2027`.
- `asked_by` names you, so that the person knows who asks.
- Leave out `provider`, `provider_page` (an https address) and `steps` (at most 3, of 80 characters) when you do not know them.
- Leave out `provider` also for a secret that is not an API key, such as an OAuth client secret, a webhook secret or a password.
  Keystore tries a key at the provider you name, and the provider refuses such a secret even when it is right.

It answers with an `id`, or with an `error` that says what to correct. Then, before you wait, open
http://localhost:5173 in the person's browser with the call of step 1, and tell them that the ask waits for the key there, for 15 minutes.

## 4. Wait for the answer

Put the `id` in place of `THE_ID`.

```bash
id=THE_ID
for i in {1..20}; do
  answer=$(curl -s "http://localhost:5173/api/agent/requests/$id")
  case "$answer" in *'"state":"waiting"'* | *'"state":"saving"'*) sleep 5 ;; *) break ;; esac
done
echo "$answer"
```

It ends when the person has answered, or after about 100 seconds. What to do for each `state`:

- `waiting` or `saving`: run it again.
- `saved`: the key is in its file, and `tested` says what its provider answered when Keystore tried it.
  - `"tested":"works"`: the provider takes the key. Use it, step 5.
  - `"tested":"refused"`: the provider does not take the key. Tell the person, and ask again, step 3, when they are ready: for the
    same project, name and `env`. If the `places` of the key show a Worker with that same `env`, ask with the call of step 7 instead.
    If the secret is not an API key, the refusal says nothing about it: ask again without `provider`. A Worker that the key
    of that same `env` was pushed to still has the old key, and the list may no longer show it: once the new key is saved, tell the
    person to push it again, step 6.
  - `"tested":"no test"` is no fault: Keystore could not tell whether the key works. Use it, step 5.
- `failed`: tell the person what `error` says; after the call of step 7 it stands in `envs`. With `"open":true` the ask still stands
  there and they can save again, so look again when they say that they did. When `error` says that another project has a key of this
  name, ask under another name.
- `cancelled` or `expired`: nothing was saved. Tell the person, and do not ask again before they are back or say so.

When it prints nothing, Keystore does not answer: step 1. An ask is kept while Keystore is off. When it prints an `error` and no
`state`, Keystore no longer has the ask: do as for `expired`.

## 5. Use the key

The command starts your program with the key in a variable. Where the program prints the key, you read `[key hidden]`.

```bash
node "KEYSTORE_FOLDER/run/keystore.mjs" run --key resend=RESEND_API_KEY -- node send-newsletter.mjs
```

To develop, the key of `dev`. Without `--env dev` the command takes the live key:

```bash
node "KEYSTORE_FOLDER/run/keystore.mjs" run --key resend=RESEND_API_KEY --env dev -- node send-newsletter.mjs
```

In a call of your own, in single quotes, so that your own shell leaves the variable alone:

```bash
node "KEYSTORE_FOLDER/run/keystore.mjs" run --key resend=RESEND_API_KEY -- bash -c 'curl -s -H "Authorization: Bearer $RESEND_API_KEY" https://api.resend.com/domains'
```

The exit code is your program's. A script can end with 0 though the provider refused the key, so read what it printed.

When the command itself could not start it, one line that begins with `keystore:` says why:

- `keystore: there is no resend.local or resend.json in the prod folder of the keys folder.` (exit code 66) right after a save, whatever
  the line's end, or for a key whose `where_at`, step 2, is in another keys folder than the command's: Keystore was started with that
  other one. Set `KEYSTORE_KEYS` for the command to the folder that holds `prod` and `dev` in the key's `where_at`.
- `there is no resend.local or resend.json in the prod folder` (exit code 66) for a key that the list has: its file was deleted.
  Ask for that key again, step 3, for the project that the list names and under the same name. Then use it. A Worker that the key of
  that same `env` was pushed to still has the old key, and the list may no longer show it: once the new key is saved, tell the person to
  push it again, step 6.
- The line ends with `--env prod takes it from there` or `--env dev takes it from there`: that is the key of the other environment, and
  with `prod` the live one. Do not switch to it by yourself. Ask for the key with the `env` that the work needs, step 3, for the project
  that the list names and under the same name. Use the other one only when the person says so.

When the provider refuses the key, tell the person and ask again, step 3, for the project that the list names and under the same name
and `env`: the new key replaces the old one. If the `places` of the key show a Worker with that same `env`, ask with the call of
step 7 instead. More about the command stands in `KEYSTORE_FOLDER/run/README.md`.

## 6. Put the key into a Cloudflare Worker

When a Cloudflare Worker reads the key, the person pushes it there from Keystore. Until then they need no Cloudflare account. The
Worker must have been deployed once, or it is not in the list they pick from. Do not put the key there by a command of your own, such as
`wrangler secret put`: Keystore would not know of it.

A push writes over the key that the Worker has, and the `env` of the Worker's place says which one that is, step 2. Do not have a key of
the other environment pushed there by yourself, only when the person says so. When they want a Worker that has the key of `dev` to go
live, that is their word: it gets the key of `prod` in place of the other, under the same name.

Once the key is saved, tell the person to:

1. Open the key at http://localhost:5173 and press `Push to Cloudflare`. A key of both `prod` and `dev` has the button at each: tell
   them which one the Worker is to get. When the key's Workers all have the newest key, the button reads `Push again`, and it leads
   to another Worker too.
2. Sign in at Cloudflare when Keystore asks for it.
3. Pick the Worker. Tell them its name.
4. Check the name in the Worker, and press `Push`. Tell them the name that the Worker's code reads: for `resend` Keystore proposes
   `RESEND_API_KEY`.

`wrangler` keeps the sign-in; Keystore holds it only while it reads the names of the Workers, and never stores, shows or logs it.

When they say that it is done, look with the call of step 2: the Worker is in the key's `places`. It does not show under which name the
Worker has the key, nor whether that is the newest key. When it did not go through, the page says why, so ask the person what it says:

- The sign-in is missing, or `The sign-in at Cloudflare did not finish.`, which it says after two minutes too: tell the person, who
  presses `Sign in at Cloudflare` again. When no browser tab opened, the page has the link `Open the sign-in page`.
- `This Cloudflare account has no Worker yet.`: the Worker was not deployed yet, or it is in another account. Once it is deployed, the
  person presses `Look again`; for another account they press `Sign in at Cloudflare`.
- Other Workers are in the list, but yours is not: the same reasons. Once it is deployed, or to pick another account of this sign-in,
  the person presses `Later` and then the button of point 1 again. For an account that this sign-in does not have, the page has no
  button there: tell the person so, and do not let them pick another Worker instead.
- The Worker already has a secret of that name: `Replace it` writes the new key over it. That is right when the Worker has the old key of
  that same `env`, and when the person wants the key of the other environment there, such as to go live; otherwise tell the person which
  name to use.
- Any other sentence: do what it says if it is your part, such as to deploy the Worker, and the person pushes again.

## 7. Replace a key that a Worker has too

A new key asked for with step 3 goes into the file alone, and the Worker keeps the old one. When the `places` of the key show a Worker
with the `env` that needs a new key, ask with this call: its card offers the file and the Workers that the key was pushed to.

```bash
curl -s http://localhost:5173/api/agent/requests -H "content-type: application/json" --data-binary @- <<'JSON'
{
  "kind": "replace",
  "app": "newsletter",
  "key": "resend",
  "envs": ["prod"],
  "why": "It expires.",
  "asked_by": { "agent": "your own name" }
}
JSON
```

`app` is the project that the list names for the key, step 2, also when you work in another.

`envs` names the environments that get the new key: `["prod"]`, or `["dev"]`. Always send it: without it the card has both ticked, and a
new key for `dev` would also replace the live one, in its Worker too. Send `["prod", "dev"]` only when one key is meant for both.

Two keys are asked for with step 3 all the same, for that project too, and the person then pushes them again to the Workers that had the
key of that same `env`, step 6: one whose file was deleted, as this call needs the file, and a secret that is not an API key, as this
call tries it at the provider that the list has.

It answers as step 3 does. Open the page and tell the person that the ask waits, as there, and wait with the call of step 4. Its `state` and `open` mean the same,
but `tested` and `error` are not at the top: they stand in `envs`, one entry for each environment, with that environment's own `state`.

- `saved` speaks of the file alone. The card tells the person whether the Worker took the new key, so ask them. When it did not, they
  press `Save again` there, or push it as in step 6.
- An entry with `"chosen":false`: your `envs` or the person left that environment out, and it keeps its old key.
- `"tested":"refused"` in `envs[].result`: the refused key is in the file, but it is not pushed, and the Worker keeps the old one. Tell the
  person, and ask again with this call when they are ready.
- `failed`: tell the person what `error` in `envs[]` says.

## 8. What Keystore leaves on this computer

For when the person wants one key gone, or all of Keystore. This is what lies where, and what is lost with it.

One key is one file: `where_at`, step 2, is its path. There is no backup of it. The key works at its provider until the person ends it
there, also without the file, and a Worker that it was pushed to still has it.

All of Keystore is in these places:

- The cloned folder, `KEYSTORE_FOLDER`: the program with the command of step 5, and the list of key names with its history.
- The keys folder: `keys` in the home folder, or the one that `KEYSTORE_KEYS` named; the `where_at` of each key shows it. It holds every
  key, also files that Keystore did not save, and other programs may read them. There is no backup. When it lies inside the cloned
  folder, the keys are lost with that folder.
- On Windows `%LOCALAPPDATA%/keystore-run`: a small helper of the command of step 5, which makes it again when it is missing.
- The sign-in at Cloudflare, once there was one: `wrangler` keeps it as `keystore-push.toml` in `~/.config/.wrangler/config`, on Windows
  in `%APPDATA%/xdg.config/.wrangler/config`, or in `~/.wrangler/config` where there is a folder `~/.wrangler`. Without it the person
  signs in again for the next push.
- The entry `keystore-computer` of Cloudflare's tools, in `~/.config/cloudflare/dev-registry/v5`, on Windows in
  `%APPDATA%/xdg.config/cloudflare/dev-registry/v5`. Keystore writes it while it runs, and it can stay when Keystore has ended. Nothing is
  lost with it.

Where `XDG_CONFIG_HOME` is set, it stands in place of `~/.config` and of `%APPDATA%/xdg.config`.

The tools that Keystore uses keep things of their own for all programs together. No key is in them and nothing is lost with them, but these
name the cloned folder, also after it is gone:

- pnpm's store: a link in its folder `projects` that leads to the cloned folder. `storeDir` in `KEYSTORE_FOLDER/node_modules/.modules.yaml`
  is the path of the store: most often `~/.local/share/pnpm/store/v11`, on Windows `%LOCALAPPDATA%/pnpm/store/v11`, and for a clone on
  another drive a folder `.pnpm-store` there. Look it up while the cloned folder is there.
- pnpm's cache: a line in `lockfile-verified.jsonl`, in `~/.cache/pnpm`, on Windows in `%LOCALAPPDATA%/pnpm-cache`.
- The logs of npm, in `~/.npm/_logs`, on Windows in `%LOCALAPPDATA%/npm-cache/_logs`, and those of `wrangler`, in the folder `logs` beside
  the `config` of the sign-in.
- The temp folder: `node-compile-cache`, which Node keeps.

Beside these they keep the packages that they downloaded, which do not name it.

Before you say that something is gone, look at each of its places. Of a key file or the keys folder, look only whether it is there.
