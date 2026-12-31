# Keystore

**Your AI agent can now use your API keys, and they stay out of the chat.** It's free and open source, for Windows and Linux.

## Give this to your agent

```
Set up Keystore for me: https://github.com/alts-agency/agent-keystore
```

It installs Keystore on your computer and opens it. All you need is Node.js 22.12 or newer and git.

## Your agent asks for a key and you paste it once

You see which key it needs and what it's for, and one button takes you to the page where you get it.

![An agent asks for a Resend key to send the weekly newsletter. You open Resend, copy the key, paste it and press Save.](assets/ask.jpeg)

## Your agent uses the key and only reads [key hidden]

```
node run/keystore.mjs run --key resend=KEY -- node -p '"Bearer " + process.env.KEY'

Bearer [key hidden]
```

The key is saved as a file on your own computer, and other programs you run can open that file too.

## Your Cloudflare Worker gets the key when it needs it

You press Push to Cloudflare, sign in and pick the Worker, and until then you don't need a Cloudflare account.

## More

[How it works, how to host it yourself and how to change it](MORE.md). MIT licence: use it, change it and share it as you like.
