// A stream that puts `[key hidden]` in place of each of the values and passes every other byte on at once. A value is
// known as it is, percent-encoded (a blank also as `+`), as a JSON string writes it, and in base64. It works on bytes, as
// output may be any. Values may hold or overlap each other, so it goes from the front and stops at the first place where
// a value may still begin: nothing from there on is let out until more comes or the output ends.
import { Transform } from 'node:stream'

const HIDDEN = Buffer.from('[key hidden]')

const SHORT = { '"': '\\"', '\\': '\\\\', '/': '\\/', '\b': '\\b', '\f': '\\f', '\n': '\\n', '\r': '\\r', '\t': '\\t' }

/** Every way to write one character. Encoders differ in which characters they encode, so each may come in any of them. */
function spellings(character) {
  let percent = ['']
  for (const byte of Buffer.from(character)) {
    const hex = byte.toString(16).padStart(2, '0')
    percent = percent.flatMap((before) => [`${before}%${hex}`, `${before}%${hex.toUpperCase()}`])
  }
  const units = character.split('').map((unit) => unit.charCodeAt(0).toString(16).padStart(4, '0'))
  const json = [units, units.map((unit) => unit.toUpperCase())].map((codes) => codes.map((code) => `\\u${code}`).join(''))
  // A form's body writes a blank as `+`.
  const plus = character === ' ' ? ['+'] : []
  return [...new Set([character, ...percent, ...plus, ...json, SHORT[character] ?? character])].map((text) => Buffer.from(text))
}

/**
 * The base64 of the value alone and behind `<anything>:`. The `:` stands at one of three places in a group of three bytes;
 * what is left off at the front is what depends on the text before it.
 */
const base64 = (value) => ['', ':', 'a:'].map((before, off) => Buffer.from(before + value).toString('base64').slice(off))

/** A form is a list of steps, and a step the list of its spellings; the base64 is one step with one spelling. */
function formsOf(values) {
  const known = new Map()
  const step = (character) => known.get(character) ?? known.set(character, spellings(character)).get(character)
  return [...new Set(values)].flatMap((value) => [Array.from(value, step), ...base64(value).map((text) => [[Buffer.from(text)]])])
}

/** The length of the form at `at`, the longest of its ways; 0 for none, and -1 while a longer one may still come. */
function lengthOf(form, bytes, at, last) {
  // All spellings are followed side by side: the places that the steps so far may have led to.
  let places = [at]
  let open = false
  for (const step of form) {
    const next = []
    for (const place of places) {
      for (const spelling of step) {
        let same = 0
        while (same < spelling.length && bytes[place + same] === spelling[same]) same++
        if (same < spelling.length) open ||= place + same === bytes.length
        else if (!next.includes(place + same)) next.push(place + same)
      }
    }
    places = next
    if (!places.length) break
  }
  if (open && !last) return -1
  return places.length ? Math.max(...places) - at : 0
}

export function blank(values) {
  const forms = formsOf(values)
  const byFirst = Array.from({ length: 256 }, (_, first) => forms.filter(([step]) => step.some((spelling) => spelling[0] === first)))
  // From the first undecided place on, and how much of it values before that place cover already: what lies before is
  // never looked at again, however long the stretch grows.
  let held = Buffer.alloc(0)
  let covered = 0

  /** The length of the longest value that begins at `at`, 0 for none, and -1 while a longer one may still come. */
  const lengthAt = (bytes, at, last) => {
    let longest = 0
    for (const form of byFirst[bytes[at]]) {
      const length = lengthOf(form, bytes, at, last)
      if (length < 0) return -1
      if (length > longest) longest = length
    }
    return longest
  }

  const pass = (stream, piece, last) => {
    const bytes = held.length ? Buffer.concat([held, piece]) : piece
    let end = covered
    let done = 0
    let at = 0
    // What is covered together ends where no value that began inside it goes on.
    const close = () => {
      if (!end || at < end) return
      stream.push(HIDDEN)
      done = at
      end = 0
    }
    for (; at < bytes.length; at++) {
      close()
      const length = lengthAt(bytes, at, last)
      if (length < 0) break
      if (!length) continue
      if (!end && at > done) stream.push(bytes.subarray(done, at))
      end = Math.max(end, at + length)
    }
    close()
    if (!end && at > done) stream.push(bytes.subarray(done, at))
    held = bytes.subarray(at)
    covered = end && end - at
  }

  return new Transform({
    transform(piece, _, done) {
      pass(this, piece, false)
      done()
    },
    flush(done) {
      pass(this, Buffer.alloc(0), true)
      done()
    },
  })
}
