import { onComputer } from './computer'
import { relative } from './format'
import { Cloud, Laptop, Monitor, Server } from 'lucide-vue-next'
import { ENVS, envName, verdictOf, type ApiActivity, type ApiBootstrap, type ApiSecret, type TargetEnv } from '../../shared/types'
import { expiryWords, readExpiry, whatItIs, whoReads } from '../../shared/expiry'
import { THIS_COMPUTER } from '../../shared/own'
import type { ConsoleApp, ConsoleKey, KeyPlace, TestVerdict } from './console-types'

// What Home and a key's page say about a key, in one place so the row, the detail and the search agree.

/** As the places record them: the key's own list calls a uat place dev, so it only fills in what no place covers. */
export function envsOf(k: ConsoleKey): TargetEnv[] {
  const seen = new Set(k.places.map((p) => p.env.toLowerCase()))
  for (const env of k.envs.map((e) => e.toLowerCase())) if (env === 'prod' || !seen.has('uat')) seen.add(env)
  return ENVS.filter((e) => seen.has(e))
}

/** The places a key can be in, in the order they are said. */
export const KEPT = [
  { id: 'computer', label: 'This computer', icon: Laptop },
  { id: 'cloudflare', label: 'Cloudflare', icon: Cloud },
  { id: 'desktop', label: 'Desktop', icon: Monitor },
  { id: 'laptop', label: 'Laptop', icon: Laptop },
  { id: 'server', label: 'Another server', icon: Server },
] as const
export type Kept = (typeof KEPT)[number]

/** Where one recorded place is: `both` is a file on each machine, and a host is another server whatever its machine says. */
export function placesOf({ kind, machine }: Pick<KeyPlace, 'machine'> & { kind: string }): Kept[] {
  const [computer, cloudflare, desktop, laptop, server] = KEPT
  if (kind === 'worker' || kind === 'pages') return [cloudflare]
  if (kind === 'host') return [server]
  if (machine === THIS_COMPUTER) return [computer]
  return machine === 'both' ? [desktop, laptop] : machine === 'desktop' ? [desktop] : machine === 'laptop' ? [laptop] : [server]
}

/** Where a key is kept: each place once, in the order of KEPT. */
export function keptIn(k: ConsoleKey): Kept[] {
  const found = new Set(k.places.flatMap(placesOf))
  return KEPT.filter((kept) => found.has(kept))
}

export function machineText(p: Pick<KeyPlace, 'machine'>): string {
  if (p.machine === 'cloudflare') return 'On Cloudflare'
  if (p.machine === 'both') return 'On the laptop and the desktop'
  if (p.machine === 'laptop' || p.machine === 'desktop') return 'On the ' + p.machine
  return 'On ' + p.machine
}
/** The same inside a sentence. */
export const onMachine = (p: Pick<KeyPlace, 'machine'>): string => machineText(p).replace(/^On/, 'on')

type Elsewhere = Pick<KeyPlace, 'where_at' | 'machine'> & { kind: string }
/** A computer's own Keystore names a Worker as one; the hosted console keeps its words. */
const namesWorker = (p: Elsewhere): boolean => onComputer() && p.kind === 'worker'

/** What the replace page says of a place no save reaches. */
export const changeThere = (p: Elsewhere & { pushable?: true }): string =>
  namesWorker(p) ? `The Worker ${p.where_at} keeps the key it has.${p.pushable ? " Push to Cloudflare on the key's page gives it the new one." : ''}` : `Keystore cannot change it. Change it in ${p.where_at} ${onMachine(p)}.`

/** The same place in the advice after a replace. */
export const nameThere = (p: Elsewhere): string => (namesWorker(p) ? `the Worker ${p.where_at}` : `the file ${p.where_at} ${onMachine(p)}`)

/**
 * The environments whose copies are not all the same. One place is blamed only when every other one there agrees; else
 * nothing says which is right.
 */
export function odd(k: ConsoleKey): { env: KeyPlace['env']; one: KeyPlace | null }[] {
  return [...new Set(k.places.map((p) => p.env))].flatMap((env) => {
    const held = k.places.filter((p) => p.env === env && p.fingerprint)
    const prints = (without?: KeyPlace) => new Set(held.filter((p) => p !== without).map((p) => p.fingerprint)).size
    if (prints() < 2) return []
    return [{ env, one: (held.length > 2 && held.find((p) => prints(p) === 1)) || null }]
  })
}

function differsWords(k: ConsoleKey): string {
  const found = odd(k)
  return found.length === 1 && found[0]!.one ? 'One place has a different key' : 'Not every place has the same key'
}

/**
 * Whether a key's half done state is a delete that did not finish: another environment is already gone, or the newest
 * change the activity has for it is a delete that failed somewhere. A failed save reads the same in the records otherwise.
 */
export function undeleted(secret: ApiSecret | null | undefined, activity: ApiActivity[] = []): boolean {
  if (!secret) return false
  if (secret.envs.some((e) => e.state === 'deleted')) return true
  const changes = activity.filter((l) => l.name === secret.name && l.appName === secret.appName && ['create', 'replace', 'delete'].includes(l.action))
  const newest = changes[0]?.at
  return changes.some((l) => l.at === newest && l.action === 'delete' && l.state === 'failed')
}

/** Search reads past accents and case, and takes the bars of a pasted description as spaces. */
const plain = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[\s|]+/g, ' ').trim()

/** Every test the key has, each with its environment: Cloudflare's as its record has them, a file's from its place. */
export function ownTests(key: ConsoleKey, secret: ApiSecret | null): { env: string; test?: ConsoleKey['test'] }[] {
  const inFiles = key.places.filter((p) => p.machine !== 'cloudflare' || !secret).map((p) => ({ env: p.env.toLowerCase(), test: p.test }))
  return [...(secret?.envs.filter((e) => e.state !== 'deleted') ?? []), ...inFiles]
}

/** What Home says of a key, in its square and in its row. Not the key's own test: a Cloudflare key's is its worst environment, and works only when all do. */
const keyVerdict = (key: ConsoleKey, secret: ApiSecret | null) => verdictOf(ownTests(key, secret).flatMap((one) => one.test ?? []))

export const testWord = (t: TestVerdict): string =>
  t === 'works' ? 'Works' : t === 'refused' ? 'Refused' : t === 'no_answer' ? 'The provider did not answer' : 'Not tested'

/** The key's last test in a sentence: what the provider said, and when. */
export function testLine(test: { state: Parameters<typeof testWord>[0]; at: string | null }, provider: string): string {
  const when = test.at ? ` ${relative(test.at)}` : ''
  if (test.state === 'works') return `Works, ${provider} accepted it${when}`
  if (test.state === 'refused') return `Refused, ${provider} did not accept it${when}`
  return testWord(test.state) + when
}

/** "Last test": one line for the key, or one per environment, named, when their verdicts differ or `named` asks for it. */
export function testLines(test: ConsoleKey['test'], places: { env: string; test?: ConsoleKey['test'] }[], provider: string, named = false): { state: TestVerdict; text: string }[] {
  const each = ENVS.flatMap((env) => {
    const own = places.filter((p) => p.env.toLowerCase() === env)
    return own.length ? [{ env, test: verdictOf(own.flatMap((p) => p.test ?? [])) }] : []
  })
  if (!(named && each.length) && new Set(each.map((one) => one.test.state)).size < 2) {
    // The key's own test also counts an environment that has no place, so it only speaks when no place does.
    const one = places.some((p) => p.test) ? verdictOf(each.map((own) => own.test)) : test
    return [{ state: one.state, text: testLine(one, provider) }]
  }
  return each.map((one) => {
    const line = testLine(one.test, provider)
    return { state: one.test.state, text: `${envName(one.env)}: ${line.charAt(0).toLowerCase()}${line.slice(1)}` }
  })
}

export const testColour = (t: TestVerdict): string =>
  t === 'works' ? 'var(--color-ok)' : t === 'refused' ? 'var(--color-bad)' : t === 'no_answer' ? 'var(--color-warn)' : 'var(--color-faint)'

export const projectName = (apps: ConsoleApp[], slug: string): string => apps.find((a) => a.slug === slug)?.name ?? slug

/** One row of Home's keys, worked out once per load so that typing only filters. */
export function keyRows(keys: ConsoleKey[], apps: ConsoleApp[], today = new Date(), data?: Pick<ApiBootstrap, 'secrets' | 'activity'> | null) {
  const secrets = new Map(data?.secrets.map((secret) => [secret.id, secret]))
  const rows = keys.map((key) => {
    const secret = secrets.get(key.id) ?? null
    const test = keyVerdict(key, secret)
    const expiry = readExpiry(key.details)
    const words = expiryWords(expiry, today)
    const project = projectName(apps, key.app)
    const what = whatItIs(key.details) ?? key.details
    const warnings = [
      key.pushFailed ? (undeleted(secret, data?.activity) ? 'Not deleted everywhere' : 'Not saved everywhere') : '',
      key.differs ? differsWords(key) : '',
      key.places.some((p) => p.on_cloudflare === 'gone') ? 'Not found on Cloudflare' : '',
    ].filter(Boolean)
    // What needs him, most urgent first. Not a key gone from Cloudflare: the squares stand in this order, and they do not change for it.
    const needs = [test.state === 'refused', words.warn, key.pushFailed, key.differs].indexOf(true)
    return {
      key,
      what,
      test,
      project,
      envs: envsOf(key),
      kept: keptIn(key),
      warnings,
      expiry: words,
      unknownExpiry: expiry === 'unknown',
      /** The day it ends, to sort by; no date sorts last. */
      endsAt: expiry instanceof Date ? expiry.getTime() : Infinity,
      rank: needs < 0 ? 4 : needs,
      text: plain([what, key.key, project, key.app, key.provider, whoReads(key.details)].join(' ')),
      described: plain(key.details ?? ''),
    }
  })
  return rows.sort((a, b) => a.rank - b.rank || a.project.localeCompare(b.project) || a.key.key.localeCompare(b.key.key))
}
export type KeyRow = ReturnType<typeof keyRows>[number]

/** Every word of the query must be somewhere in the row, or the query a stretch of the description as pasted. */
export function findRows(rows: KeyRow[], query: string): KeyRow[] {
  const asked = plain(query)
  const words = asked.split(' ')
  const hit = (row: KeyRow) => words.every((word) => row.text.includes(word)) || (words.length > 1 && row.described.includes(asked))
  return rows.filter(hit)
}

export function projectsByKeys(rows: KeyRow[]): { id: string; name: string }[] {
  const found = new Map<string, { id: string; name: string; keys: number }>()
  for (const { key, project } of rows) {
    const entry = found.get(key.app) ?? { id: key.app, name: project, keys: 0 }
    entry.keys += 1
    found.set(key.app, entry)
  }
  return [...found.values()].sort((a, b) => b.keys - a.keys || a.name.localeCompare(b.name)).map(({ id, name }) => ({ id, name }))
}

/** The rows found under their projects. The projects keep the order they have when nothing is searched for. */
export function grouped(all: KeyRow[], found: KeyRow[]): { id: string; name: string; rows: KeyRow[] }[] {
  return projectsByKeys(all).flatMap((project) => {
    const rows = found.filter((row) => row.key.app === project.id)
    return rows.length ? [{ ...project, rows }] : []
  })
}

/** Projects on Cloudflare; a token for one project is for a Worker, not a Pages project. */
export const cloudflareProjects = <T extends { worker: string }>(apps: T[]): T[] => apps.filter((a) => a.worker)
export const workerProjects = <T extends { worker: string; kind: string }>(apps: T[]): T[] => cloudflareProjects(apps).filter((a) => a.kind !== 'pages')
