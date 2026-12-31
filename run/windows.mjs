// Windows starts a `.com` or `.exe` itself; a `.bat` or `.cmd`, such as `npm`, is run by `cmd.exe`, as by hand.
import { lstatSync } from 'node:fs'
import { delimiter, extname, join, resolve } from 'node:path'

const STARTED = ['.com', '.exe', '.bat', '.cmd']

const isFile = (path) => {
  try {
    // Not followed: the `python` of the Microsoft Store is a link that starts but cannot be opened.
    return !lstatSync(path).isDirectory()
  } catch {
    return false
  }
}

/** The file that a name means by hand, or undefined: a bare name is looked up in `PATH`, any other is a path. */
function find(program, env) {
  const variable = (name) => env[Object.keys(env).find((key) => key.toUpperCase() === name)] ?? ''
  const order = variable('PATHEXT').toLowerCase().split(';').filter((ending) => STARTED.includes(ending))
  const names = (order.length ? order : STARTED).map((ending) => program + ending)
  if (STARTED.includes(extname(program).toLowerCase())) names.unshift(program)
  if (/[\\/:]/.test(program)) return names.map((name) => resolve(name)).find(isFile)
  // A folder in PATH may stand in quotes, and may then hold the `;` itself.
  const folders = (variable('PATH').match(new RegExp(`("[^"]*"|[^"${delimiter}])+`, 'g')) ?? []).map((folder) => folder.replaceAll('"', ''))
  return folders.flatMap((folder) => names.map((name) => resolve(join(folder, name)))).find(isFile)
}

/**
 * One word of the line for `cmd.exe`, which reads it once, and the `.cmd` reads it again. Plain quotes hold in both, and
 * `%cd:~,%` is nothing, put there so that no `%NAME%` is left. A harmless word stays bare, for a `.cmd` that compares `%1`.
 */
const quoted = (word) => `"${word.replace(/(\\*)("|$)/g, (_, slashes, quote) => slashes + slashes + quote + quote).replaceAll('%', '%%cd:~,%')}"`
const written = (word) => (/^[\w./:\\-]+$/.test(word) ? word : quoted(word))

/** What `spawn` takes to start the program, or undefined when there is none that Windows starts. */
export function onWindows(program, args, env) {
  const file = find(program, env)
  if (!file) return
  if (!/\.(bat|cmd)$/i.test(file)) return { file, args, options: { argv0: program } }
  if (args.some((arg) => /[\r\n]/.test(arg))) throw { exit: 64, say: 'a .bat or .cmd program takes no argument with a line break in it.' }
  const line = [quoted(file), ...args.map(written)].join(' ')
  const cmd = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe')
  return { file: cmd, args: ['/d', '/e:on', '/v:off', '/s', '/c', `"${line}"`], options: { windowsVerbatimArguments: true } }
}
