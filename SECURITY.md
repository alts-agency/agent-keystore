# Security

This page is about a Keystore on your own computer, the one that `npm start` opens.

## Report a problem

Report it privately through GitHub: [open a report](https://github.com/alts-agency/agent-keystore/security/advisories/new). Please don't open a public issue for it, and never put a real key in a report.

## Where your keys are

Each key is a plain file in the folder `keys` of your home folder, or in the folder that `KEYSTORE_KEYS` names. The list that Keystore keeps holds each key's name, a shortened form and a fingerprint, not the key itself. Any program that runs under your account can open the files, and so can an agent that sets out to read them. Keystore keeps a key out of the chat.

## Who can reach it

Keystore answers at `127.0.0.1:5173`, so only programs on your computer reach it. It has no sign-in.

## Where a key goes

- To Resend, OpenAI, Anthropic or GitHub, once, when you save a key of theirs, to see whether it works.
- To your own Cloudflare account, when you press Push to Cloudflare. `wrangler`, Cloudflare's own tool, keeps the sign-in.
- To the program that you or your agent start with `run/keystore.mjs`. What that program does with the key is up to the program.

Beside that, the first start downloads the packages that Keystore is built from.
