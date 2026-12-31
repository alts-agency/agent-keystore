// Finds the file of a key, reads its value, and lists the texts that must not be seen in the output. What cannot be served is thrown as `{ exit, say }`, a sentence that may
// name the key and never holds its value; any other error is not for printing, because Node's own words can carry it.
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'

const refuse = (say) => ({ exit: 66, say })

/**
 * `word` is a key's name, or `<name>.<field>` for one field of a JSON key. `env` is `prod` or `dev`; a key that is only in
 * the other one is never taken from there, only named. `hidden` holds the value, and what a program that opens the file
 * itself could print of it.
 */
export function readKey(word, env) {
  const { path, file, field, elsewhere } = find(word, env)
  // `trim` takes a BOM off as well.
  const text = readFileSync(path, 'utf8').trim()
  const { json, strings } = parse(text)
  const value = field === undefined ? text : fieldOf(json, field, file, elsewhere)
  if (value.length < 8) throw refuse(`the value in ${file} is shorter than 8 characters, too short to be hidden in the output.`)
  const parts = [text, ...strings].flatMap((part) => [part, ...part.split(/\r?\n/)]).map((part) => part.trim())
  return { value, hidden: [value, ...parts.filter((part) => part.length >= 12)] }
}

/**
 * A name may hold a dot itself, so the whole word is a name first, and then it is cut at its dots from the right.
 * `elsewhere` is what to say when the field cannot be given and a key with a longer name is in the other folder.
 */
function find(word, env) {
  const folder = process.env.KEYSTORE_KEYS || join(homedir(), 'keys')
  const other = env === 'prod' ? 'dev' : 'prod'
  const missing = (files) => `there is no ${files.slice(0, -1).join(', ')} or ${files.at(-1)} in the ${env} folder of the keys folder`
  const onlyInOther = (files) =>
    files.some((file) => existsSync(join(folder, other, file))) ? `${missing(files)}, but there is one in the ${other} folder: --env ${other} takes it from there.` : undefined
  const looked = []
  for (let dot = word.length; dot > 0; dot = word.lastIndexOf('.', dot - 1)) {
    const field = dot < word.length ? word.slice(dot + 1) : undefined
    for (const ending of ['local', 'json']) looked.push({ file: `${word.slice(0, dot)}.${ending}`, field })
  }
  for (const { file, field } of looked) {
    let path, inside
    try {
      path = realpathSync(join(folder, env, file))
      inside = relative(realpathSync(folder), path)
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
      continue
    }
    const longer = looked.slice(0, looked.findIndex((one) => one.field === field)).map((one) => one.file)
    const elsewhere = onlyInOther(longer)
    if (isAbsolute(inside) || /^\.\.([\\/]|$)/.test(inside)) throw refuse(elsewhere ?? `${file} lies outside the keys folder, so it is not read.`)
    return { path, file, field, elsewhere }
  }
  const files = looked.map(({ file }) => file)
  throw refuse(onlyInOther(files) ?? `${missing(files)}.`)
}

/** What the text is as JSON, and its string values at any depth; nothing of both when it is no JSON. */
function parse(text) {
  const strings = []
  try {
    const json = JSON.parse(text, (_, value) => {
      if (typeof value === 'string') strings.push(value)
      return value
    })
    return { json, strings }
  } catch {
    // The words of this error quote the text.
    return { strings: [] }
  }
}

function fieldOf(json, field, file, elsewhere) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw refuse(elsewhere ?? `${file} is no JSON object, so it has no field ${field}.`)
  if (!Object.hasOwn(json, field)) throw refuse(elsewhere ?? `${file} has no field ${field}.`)
  if (typeof json[field] !== 'string') throw refuse(elsewhere ?? `the field ${field} of ${file} is not a string.`)
  return json[field].trim()
}
