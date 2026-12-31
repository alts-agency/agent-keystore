# Run a program with a key you never see

```
node run/keystore.mjs run --key <name>=<VARIABLE> [--key ...] [--env prod|dev] -- <program> <arguments>
```

The key goes into that environment variable of that one program. You write the variable where the key belongs, and where
the program prints the key you read `[key hidden]`. Folder, other variables, standard input and exit code are as by hand.

Python:

```
node run/keystore.mjs run --key cloudflare-keystore-token=CF_TOKEN -- python -c "
import os, urllib.request
ask = urllib.request.Request('https://api.cloudflare.com/client/v4/user/tokens/verify')
ask.add_header('Authorization', 'Bearer ' + os.environ['CF_TOKEN'])
print(urllib.request.urlopen(ask).read().decode())"
```

A shell, with the key inside an address (single quotes, so that your own shell leaves `$KEY` alone):

```
node run/keystore.mjs run --key <name>=KEY -- bash -c 'curl -s "https://a.example/signin/$KEY"'
```

Two keys, both of `dev` (each `--key` has a variable of its own):

```
node run/keystore.mjs run --key <name>=ID --key <other name>=SECRET --env dev -- bash -c 'curl -s -u "$ID:$SECRET" https://a.example/'
```

One field of a JSON key, here an id and a secret for two headers:

```
node run/keystore.mjs run --key <name>.CF-Access-Client-Id=ID --key <name>.CF-Access-Client-Secret=SECRET -- bash -c 'curl -s -H "CF-Access-Client-Id: $ID" -H "CF-Access-Client-Secret: $SECRET" https://a.example/'
```

On Windows this `bash` must be Git's. The `bash` of a PowerShell session is WSL (Linux): it does not get the variable, and
the call goes out without the key. Name Git's there: `-- "C:/Program Files/Git/bin/bash.exe" -c ...`.

## What it takes

- A key is looked for as `<name>.local`, else `<name>.json`, in the `prod` folder of the keys folder, which is `~/keys` or
  `KEYSTORE_KEYS`. The variable holds its whole text, also of several lines, without blanks at the ends. A value has 8
  characters or more.
- `--key <name>.<field>=<VARIABLE>` gives one field of a JSON key: a string at the top of its object. A name may hold a dot
  itself, so a key with the whole name is taken first.
- With `--env dev` all keys of the call are looked for in the `dev` folder. A key that is only in the other folder is not
  taken from there: the command says where it is and starts nothing.
- A program that wants the key as a file, such as `ssh`, is not served.
- On Windows `.com`, `.exe`, `.bat` and `.cmd` programs are started (`npm` is a `.cmd`), by a name in the `PATH` or by a
  path, so one in the current folder as `./name`. A `.bat` or `.cmd` takes no argument with a line break in it.

## How it ends

- On Ctrl+C the command waits for the program's last words and gives its exit code.
- When whoever reads the output closes it (`| head -1`), the command ends the program.
- After the program's end the command does not wait for what it left in the background, such as a server: it is ended.
  Elsewhere than on Windows it goes on when it made a session of its own.
- On Windows all that the program started is ended with the command, also when the command itself is killed. Only what
  another program of Windows started for it goes on: a Linux program of WSL, a scheduled task.
- The first start on a Windows machine takes about a second longer. The command then makes a small helper, once for each
  user, in `%LOCALAPPDATA%/keystore-run/`. The helper gets the command's process number, no key and no name of one.
- Elsewhere than on Windows the command passes `SIGINT`, `SIGTERM`, `SIGHUP` and `SIGQUIT` on to the program and what it
  started, and gives 128 + the signal's number when the program ended by one. A `SIGKILL` of the command cannot be caught:
  the program then goes on. The program has no `/dev/tty` there, so it cannot ask for a password that way.

## What is hidden

You read `[key hidden]` where the program prints a value in one of these forms:

- as it is;
- percent-encoded, a blank also as `+`;
- as a JSON string writes it;
- in base64, alone or as `<anything>:<value>` of a Basic header.

In a file of several lines or of JSON each line and each string value of 12 characters or more counts as a value, also when
you asked for one field only. No other form is hidden: not the base64 kind for addresses (`-` and `_`), not base64 with
something behind the value (the line break of `echo`, the `:` of `curl -u "$KEY:"`), no hash, nothing encoded twice.

This stops accidents. It does not stop an agent that sets out to read a key file.

## Exit codes

Once the program has started, the exit code is the program's. Before that, nothing was started and one line on standard
error, beginning `keystore:`, says why:

| Code | Why |
|---|---|
| 64 | wrong words, a bad name of a key or a variable, the same variable twice, a program that cannot be started |
| 66 | no such file in the folder asked for, a file outside the keys folder, a value under 8 characters, a field that is not there or is no string |
| 70 | the command itself failed, or on Windows its helper could not be made or did not answer |
