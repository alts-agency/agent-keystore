// Starts the program with the keys in its environment, sends both its outputs through `blank`, and gives its exit code.
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, constants as flags, mkdtempSync, openSync, rmSync } from 'node:fs'
import { Socket } from 'node:net'
import { constants, tmpdir } from 'node:os'
import { join } from 'node:path'
import { blank } from './blank.mjs'
import { endTogether } from './job.mjs'
import { onWindows } from './windows.mjs'

const WINDOWS = process.platform === 'win32'
// Windows sends these to the program itself, so there the command only has to outlive them.
const SIGNALS = WINDOWS ? ['SIGINT', 'SIGBREAK'] : ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT']

/**
 * A pipe for each output, as a shell gives one. Node's own `pipe` is a socket outside Windows, and a program that opens
 * `/dev/stdout` by its path cannot open a socket. Node makes no real pipe itself, so it is a named one, gone from the
 * disk before the program starts.
 */
function realPipes() {
  const folder = mkdtempSync(join(tmpdir(), 'keystore-run-'))
  try {
    const paths = ['out', 'err'].map((name) => join(folder, name))
    if (spawnSync('mkfifo', paths, { stdio: 'ignore' }).status !== 0) throw new Error('no pipe')
    // The reading end first, and without waiting: each end waits for the other one otherwise.
    const reads = paths.map((path) => openSync(path, flags.O_RDONLY | flags.O_NONBLOCK))
    return { reads, writes: paths.map((path) => openSync(path, 'w')) }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

/** `keys` is a list of `{ variable, value, hidden }`; `hidden` are the texts to blank. */
export async function runProgram(program, args, keys, stdout, stderr) {
  const env = { ...process.env }
  for (const { variable, value } of keys) {
    // Windows takes `CF_TOKEN` and `cf_token` for one variable, and the program would read the old one.
    if (WINDOWS) for (const name of Object.keys(env)) if (name.toUpperCase() === variable.toUpperCase()) delete env[name]
    env[variable] = value
  }
  const values = keys.flatMap(({ hidden }) => hidden)

  const start = WINDOWS ? onWindows(program, args, env) : { file: program, args, options: { detached: true } }
  if (!start) throw notStarted(program)
  if (WINDOWS) await endTogether()

  let child
  let ended = null
  /** Outside Windows the program is the first of a group of its own, and whatever it started is in it. */
  const toGroup = (signal) => {
    if (WINDOWS) return
    try {
      process.kill(-child.pid, signal)
    } catch {
      // Nothing is left of it, or it is another user's.
    }
  }
  let signalled = false
  /** Once the program has ended, only a leftover or a reader that takes nothing still holds the command: not for ever. */
  const leaveSoon = () => {
    const leave = () => {
      toGroup('SIGKILL')
      process.exit(ended.code)
    }
    setTimeout(leave, 1000).unref()
  }
  const onSignal = (signal) => {
    signalled = true
    toGroup(signal)
    if (ended) leaveSoon()
  }
  for (const signal of SIGNALS) process.on(signal, onSignal)

  const pipes = WINDOWS ? null : realPipes()
  try {
    // It throws for some programs and gives an `error` event for others.
    child = spawn(start.file, start.args, { ...start.options, env, stdio: ['inherit', ...(pipes?.writes ?? ['pipe', 'pipe'])] })
    await once(child, 'spawn')
  } catch (error) {
    pipes?.reads.forEach((fd) => closeSync(fd))
    if (!error.syscall?.startsWith('spawn')) throw error
    throw notStarted(program)
  } finally {
    // The output ends when the last writer has closed it, so the command itself keeps none open.
    pipes?.writes.forEach((fd) => closeSync(fd))
  }
  // A kill that comes too late.
  child.on('error', () => {})

  let killer
  const endProgram = () => {
    if (ended) return
    if (WINDOWS) return child.kill()
    toGroup('SIGTERM')
    killer ??= setTimeout(toGroup, 1000, 'SIGKILL')
  }
  const [out, err] = pipes ? pipes.reads.map((fd) => new Socket({ fd, readable: true, writable: false })) : [child.stdout, child.stderr]
  const outputs = [passOn(out, blank(values), stdout, endProgram), passOn(err, blank(values), stderr, endProgram)]

  await new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      ended = { code: code ?? 128 + constants.signals[signal] }
      resolve()
    })
  })
  clearTimeout(killer)
  if (signalled) leaveSoon()
  await lastWords(outputs)
  toGroup('SIGKILL')
  return ended.code
}

function notStarted(program) {
  const why = WINDOWS ? 'only .com, .exe, .bat and .cmd programs are' : 'it is not in the PATH, or is no program'
  return { exit: 64, say: `${program} could not be started: ${why}.` }
}

/** Sends one output through `hide` to the command's own; `onGone` is called when who reads that one has left. */
function passOn(from, hide, to, onGone) {
  const output = { from, hide, to, over: false }
  output.done = new Promise((resolve) => {
    const over = () => {
      output.over = true
      resolve()
    }
    hide.once('end', over)
    from.once('error', () => hide.end())
    // `from` stays open until the program has ended: closed before, the program would fill the other output with errors.
    to.once('error', () => {
      over()
      onGone()
    })
  })
  from.pipe(hide).pipe(to, { end: false })
  return output
}

/**
 * After the program's end: waits until all it has written is passed on. A process that it left in the background can hold
 * an output open, so that is half a second at most, not counting the time in which the reader takes nothing.
 */
async function lastWords(outputs) {
  let timer
  const moment = new Promise((resolve) => {
    let turns = 10
    timer = setInterval(() => {
      if (outputs.some(({ to }) => to.writableNeedDrain)) return
      if (!--turns) return resolve()
      for (const output of outputs) output.read = output.from.bytesRead
    }, 50)
  })
  await Promise.race([Promise.all(outputs.map(({ done }) => done)), moment])
  clearInterval(timer)
  for (const { from, hide, over, read } of outputs) {
    from.unpipe(hide)
    // From a leftover that still prints, the last bytes may be the start of a key that is cut here: those are not shown.
    if (!over && read === from.bytesRead) hide.end()
    from.destroy()
  }
}
