// `run`: starts a program with keys in its environment, so that the agent who starts it never holds one. Its own
// messages are fixed sentences: no error of Node is ever printed, because its words can carry the value.
import { readKey } from './key.mjs'
import { runProgram } from './program.mjs'

const LINE = 'node run/keystore.mjs run --key <name>=<VARIABLE> [--key ...] [--env prod|dev] -- <program> <arguments>'
const HELP = `${LINE}

Starts the program with the key in that environment variable. You write $VARIABLE and never see the key.

- Several keys: one --key for each, each with a variable of its own.
- A key is looked for as <name>.local, else <name>.json, in the prod folder of the keys folder: ~/keys, or KEYSTORE_KEYS.
  With --env dev all of them are looked for in the dev folder. A value has 8 characters or more.
- One field of a JSON key: --key <name>.<field>=<VARIABLE>. Without a field the variable holds the whole text.
- Where the program prints the key you read [key hidden]: as it is, percent-encoded (a blank also as +),
  as a JSON string writes it, and in base64, alone or as <anything>:<value> of a Basic header. In a file of several lines
  or of JSON this holds for each line and each string value of 12 characters or more. No other form is hidden.
- A program that wants the key as a file, such as ssh, is not served.
- The program ends as by hand, also on Ctrl+C. What it leaves in the background is ended with it.
- On Windows .com, .exe, .bat and .cmd programs are started, npm too.
- On Windows bash must be Git's. The bash of a PowerShell session is WSL and does not get the variable, so name it:
  -- "C:/Program Files/Git/bin/bash.exe" -c 'curl -H "Authorization: Bearer $VARIABLE" https://...'

Exit codes and examples: run/README.md
`

// With NODE_DEBUG set, Node writes what it does to `process.stderr` of this command: the environment it starts the program
// with, and each piece of output before it is blanked. So only the command itself holds the real one.
const { stdout, stderr } = process
Object.defineProperty(process, 'stderr', { value: { write: () => true } })

function stop(exit, say) {
  stderr.write(`keystore: ${say}\n`)
  process.exitCode = exit
}

async function main(words) {
  if (!words.length) return stdout.write(HELP)
  const cut = words.indexOf('--')
  const [verb, ...options] = cut < 0 ? words : words.slice(0, cut)
  const [program, ...args] = cut < 0 ? [] : words.slice(cut + 1)
  const given = { '--key': [], '--env': [] }
  let wrong = verb !== 'run' || !program
  for (let i = 0; i < options.length; i += 2) {
    if (Object.hasOwn(given, options[i]) && options[i + 1]) given[options[i]].push(options[i + 1])
    else wrong = true
  }
  const { '--key': pairs, '--env': envs } = given
  if (wrong || !pairs.length || envs.length > 1) throw { exit: 64, say: `the line is: ${LINE}` }

  const [env = 'prod'] = envs
  if (env !== 'prod' && env !== 'dev') throw { exit: 64, say: 'after --env comes prod or dev.' }
  const asked = pairs.map(nameAndVariable)
  const variables = asked.map(({ variable }) => (process.platform === 'win32' ? variable.toUpperCase() : variable))
  if (new Set(variables).size < variables.length) throw { exit: 64, say: 'each --key needs a variable of its own, and on Windows T and t are the same one.' }

  // Every key is read before anything starts.
  const keys = asked.map(({ name, variable }) => ({ variable, ...readKey(name, env) }))
  process.exitCode = await runProgram(program, args, keys, stdout, stderr)
}

function nameAndVariable(pair) {
  const [name, ...rest] = pair.split('=')
  const variable = rest.join('=')
  if (!/^[\w.-]+$/.test(name) || name.includes('..')) throw { exit: 64, say: "a key's name holds only letters, digits, '.', '_' and '-', and no '..'." }
  if (!/^[A-Za-z_]\w*$/.test(variable)) throw { exit: 64, say: "after the key's name comes = and a variable's name of letters, digits and '_', not starting with a digit." }
  return { name, variable }
}

process.on('uncaughtException', () => stop(70, 'the command itself failed.'))
// Who reads the output may leave before its end.
for (const out of [stdout, stderr]) out.on('error', () => {})

main(process.argv.slice(2)).catch(({ exit = 70, say = 'the command itself failed, and the program was not started.' }) => stop(exit, say))
