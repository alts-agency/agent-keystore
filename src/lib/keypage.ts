import { onComputer } from './computer'
import { providerName } from '../../shared/providers'
import { square } from './home'
import { envsOf, keyRows, machineText, odd, ownTests, placesOf, undeleted } from './keys'
import type { ConsoleKey, KeyPlace } from './console-types'
import { THIS_COMPUTER } from '../../shared/own'
import { ENV_LABEL, ENVS, envName, verdictOf, type ApiActivity, type ApiEnvState, type ApiSecret, type TargetEnv } from '../../shared/types'
import { cloudflareTarget, destinationFor } from '../../shared/naming'
import { dayText, expiryWords, readExpiry } from '../../shared/expiry'

// What the page of one key says: what Home's square says, when it expires, what is wrong, and where it is kept.
export const day = (date: Date | string): string => dayText(new Date(date))

/** The list's words without the "Expires" that the page's label already says. */
export function expiryLine(details: string | null | undefined, today = new Date()): { text: string; warn: boolean } {
  const expiry = readExpiry(details)
  const { text, warn } = expiryWords(expiry, today)
  const short = expiry === 'never' ? 'Never' : expiry === 'unknown' ? 'Not known' : text.replace(/^(Expires|Expired) (in )?/, (_, __, within) => (within ? 'In ' : ''))
  const said = short.charAt(0).toUpperCase() + short.slice(1)
  const counted = expiry instanceof Date && /day/.test(text)
  return { text: counted ? `${said}, ${dayText(expiry)}` : said, warn }
}

/** The end as Home's rows say it, and the date behind it where those words only count the days: nothing else on the page has it. */
export function endLine(details: string | null | undefined, today = new Date()): { text: string; warn: boolean } {
  const expiry = readExpiry(details)
  const { text, warn } = expiryWords(expiry, today)
  return { text: warn && expiry instanceof Date ? `${text}, ${dayText(expiry)}` : text, warn }
}

/** The top of the page: the key's own square on Home, and the verdict its shield and colour come from. */
export function headline(key: ConsoleKey, secret: ApiSecret | null) {
  const row = keyRows([key], [], new Date(), { secrets: secret ? [secret] : [], activity: [] })[0]!
  return { ...square(row), verdict: row.test.state }
}

function placeName(p: KeyPlace): string {
  if (p.kind === 'file' || p.kind === 'env_file') return `the file ${p.where_at.split(/[\\/]/).pop()} in ${envName(p.env)}`
  return `the ${p.kind === 'worker' ? 'Worker' : p.kind === 'pages' ? 'Pages project' : 'host'} ${p.where_at}`
}

/**
 * A key file in the keys folder. A computer's own Keystore marks a file that is in another one. The desktop's folder is judged by its
 * end, as the console is not told where it is; the Worker has the last word.
 */
export const inKeysFolder = (key: ConsoleKey, p: KeyPlace): boolean =>
  onComputer() ? p.kind === 'file' && p.machine === THIS_COMPUTER && !p.elsewhere :
  p.kind === 'file' && p.machine === 'desktop' &&
  p.where_at.replaceAll('\\', '/').toLowerCase().endsWith(`/keys/${p.env.toLowerCase() === 'prod' ? 'prod' : 'dev'}/${key.key.toLowerCase()}.local`)

/** Whether the replace page can save this key: a Cloudflare record, or a key file in the keys folder. */
export const replaceable = (key: ConsoleKey, secret: ApiSecret | null): boolean => !!secret || key.places.some((p) => inKeysFolder(key, p))

/** How an agent gets at the key. A computer's own Keystore has the command alone, which looks in one folder of key files. */
export function findLine(key: ConsoleKey): string {
  if (!onComputer()) return `GET /api/agent/keys?q=${key.key}`
  const files = key.places.filter((p) => p.kind === 'file').map((p) => p.env.toLowerCase())
  const envs: string[] = files.length ? files : envsOf(key)
  return `node run/keystore.mjs run --key ${key.key}=KEY ${envs.length && !envs.includes('prod') ? '--env dev ' : ''}-- <program>`
}

/** Each environment's own test. */
function envTests(key: ConsoleKey, secret: ApiSecret | null) {
  const own = ownTests(key, secret)
  return ENVS.flatMap((env) => {
    const tests = own.filter((one) => one.env === env)
    return tests.length ? [{ env, ...verdictOf(tests.flatMap((one) => one.test ?? [])) }] : []
  })
}

/** The places the daily look no longer found, each once: two places may mean the same Worker, and a Pages project has one name for its environments. */
function goneFromCloudflare(key: ConsoleKey): string[] {
  const names = key.places.flatMap((p) => {
    const target = p.on_cloudflare === 'gone' && cloudflareTarget(p)
    if (!target) return []
    return target.kind === 'pages' ? `The Pages project ${target.name} in ${envName(p.env)}` : `The Worker ${target.name}`
  })
  return [...new Set(names)].map((name) => `${name} on Cloudflare no longer has this key.`)
}

/** One sentence each, shown above the facts. Advice only where the page has the button. */
export function problems(key: ConsoleKey, secret: ApiSecret | null, activity: ApiActivity[] = []): string[] {
  const advise = (advice: string) => (replaceable(key, secret) ? ` ${advice}` : '')
  const found = odd(key).map(({ env, one }) => {
    const said = one ? `One place has a different key: ${placeName(one)}.` : `Not every place in ${envName(env)} has the same key.`
    // A file in another folder keeps its key, so a replace would not make them the same.
    const apart = onComputer() && key.places.some((p) => p.env === env && p.fingerprint && !inKeysFolder(key, p))
    return apart ? said : said + advise('Replace the key to make them the same.')
  })
  const inState = (state: ApiEnvState['state']) => secret?.envs.filter((e) => e.state === state).map((e) => ENV_LABEL[e.env]) ?? []
  const failed = inState('push_failed').join(' and ')
  // A delete that failed in one place leaves the rest deleted, and saving would not finish it.
  if (failed) {
    found.push(
      undeleted(secret, activity)
        ? `Not deleted everywhere: ${failed}. Delete the key again.`
        : `Not saved everywhere: ${failed}. Replace the key to save it again.`,
    )
  }
  const who = providerName(key.provider) ?? 'The provider'
  const refusal = (what: string, at: string | null) => `${who} refused ${what}${at ? ` on ${day(at)}` : ''}.`
  const tests = envTests(key, secret)
  const refused = tests.filter((t) => t.state === 'refused')
  if (refused.length && refused.length < tests.length) found.push(...refused.map((t) => refusal(`the ${envName(t.env)} key`, t.at)))
  else if (refused.length) found.push(refusal('this key', verdictOf(refused).at))
  // A save that did not land leaves its verdict on the key alone; a deleted environment may have left it there too.
  else if (key.test.state === 'refused' && !secret?.envs.some((e) => e.state === 'deleted' && e.test.state === 'refused')) found.push(refusal('this key', key.test.at))
  return [...found, ...goneFromCloudflare(key)]
}

export function held(key: ConsoleKey, secret: ApiSecret | null, p: KeyPlace) {
  const base = { id: p.id, icons: placesOf(p).map(({ icon }) => icon), test: p.test ?? key.test }
  if (p.kind !== 'worker' && p.kind !== 'pages') {
    return { ...base, kind: p.kind === 'host' ? 'On a host' : 'In a file', how: p.kind === 'host' ? p.where_at : machineText(p) }
  }
  // Nothing tests a pushed key where it is, so its line says when it went there.
  if (onComputer() && p.cloudflare_name) return { ...base, kind: 'On Cloudflare', how: `${p.where_at} reads it as ${p.cloudflare_name}`, pushedAt: p.checked_at }
  // Cloudflare tests each environment. A uat place recorded before uat had its own name says dev, so then the script tells.
  const own = secret?.envs.find((e) => e.env === p.env) ?? secret?.envs.find((e) => destinationFor(secret.kind, secret.worker, e.env) === p.where_at)
  return { ...base, kind: 'In Cloudflare', how: `Read by the ${p.kind === 'worker' ? 'Worker' : 'Pages project'} ${p.where_at}`, test: own?.test ?? base.test }
}

/** A copy is made from a stored value, so a key saved nowhere has nothing to copy. */
export const savedEnvs = (secret: ApiSecret): TargetEnv[] => secret.envs.filter((e) => e.state === 'in_cloudflare' || e.state === 'stale').map((e) => e.env)
export const canCopy = (secret: ApiSecret): boolean => secret.kind === 'worker' && savedEnvs(secret).length > 0

/** What the store will call a copy, one name per environment. */
export const storeNames = (slug: string, name: string, envs: string[]): string => envs.map((env) => `${slug}__${name}__${env.toUpperCase()}`).join(', ')

/** One line per place, Live first. The place's recorded day is only said while no test has run: it is not the day of a test. */
export function placeLines(key: ConsoleKey, secret: ApiSecret | null) {
  return ENVS.flatMap((env) =>
    key.places
      .filter((p) => p.env.toLowerCase() === env)
      .map((p) => {
        const found = held(key, secret, p)
        const pushedAt = 'pushedAt' in found ? found.pushedAt : null
        return { env, ...found, pushedAt, recordedAt: found.test.state === 'unverified' && !pushedAt ? p.checked_at : null }
      }),
  )
}
