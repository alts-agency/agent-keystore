import { providerName } from '../shared/providers'
import { BadRequest, cleanText } from './core'
import type { Env } from './index'
import { cleanEnv, cleanFileKey, cleanFingerprint, cleanSlug, IN_CLOUDFLARE, json, now, readBody, type EnvName } from './requests'

const MAX_REPORTS = 200
/** A test dated later than this would make every report after it look old. */
const CLOCK_SLACK_MS = 10 * 60_000

interface TestReport {
  app: string
  key: string
  env: EnvName
  fingerprint: string
  state: 'works' | 'refused' | 'no_answer'
  at: string
}

function cleanReport(item: unknown): TestReport {
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw new BadRequest('a report is an object')
  const given = item as Record<string, unknown>
  const [app, key, envName, fingerprint] = [cleanSlug(given.app), cleanFileKey(given.key), cleanEnv(given.env), cleanFingerprint(given.fingerprint)]
  if (!fingerprint) throw new BadRequest('a fingerprint is 8 hex characters')
  const { state, at } = given
  if (state !== 'works' && state !== 'refused' && state !== 'no_answer') throw new BadRequest('a state is works, refused or no_answer')
  // Without its zone a time could be hours off.
  if (typeof at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d[\d:.]*(Z|[+-]\d\d:?\d\d)$/.test(at) || Number.isNaN(Date.parse(at))) {
    throw new BadRequest('a time is an ISO date and time with its zone')
  }
  if (Date.parse(at) > Date.now() + CLOCK_SLACK_MS) throw new BadRequest('that time is in the future')
  return { app, key, env: envName, fingerprint, state, at: new Date(at).toISOString() }
}

/** Of two reports on one value the later counts, but no answer never counts against works or refused. */
function counts(report: TestReport, against: TestReport): boolean {
  const silent = report.state === 'no_answer'
  return silent === (against.state === 'no_answer') ? report.at >= against.at : !silent
}

/**
 * Every report beside what its key's files of that environment hold, copies of the tested value taken together. The
 * reports are one bound list, so 200 cost as many statements as one.
 */
const HELD_TESTS = `WITH sent AS (
    SELECT key AS i, json_extract(value, '$.app') AS app, json_extract(value, '$.key') AS name, json_extract(value, '$.env') AS env,
           json_extract(value, '$.fingerprint') AS fingerprint, json_extract(value, '$.state') AS state, json_extract(value, '$.at') AS at,
           json_extract(value, '$.counts') AS counts
      FROM json_each(?)
  ), held AS (
    SELECT t.i, t.env, t.fingerprint, t.state, t.at, t.counts, s.id AS secret_id, s.name, s.provider, s.where_kind, a.name AS app_name,
           COUNT(p.id) AS files, COALESCE(SUM(p.fingerprint = t.fingerprint), 0) AS same,
           COALESCE(MAX(p.fingerprint = t.fingerprint AND p.test_at > t.at), 0) AS newer,
           COALESCE(MAX(p.fingerprint = t.fingerprint AND p.test_state IN ('works', 'refused')), 0) AS answered,
           COALESCE(MAX(p.fingerprint = t.fingerprint AND p.test_state = 'refused'), 0) AS refused
      FROM sent t
      LEFT JOIN apps a ON a.slug = t.app
      LEFT JOIN secrets s ON s.app_id = a.id AND s.name = t.name AND s.deleted_at IS NULL
      LEFT JOIN places p ON p.secret_id = s.id AND p.env = t.env AND p.machine <> 'cloudflare'
     GROUP BY t.i
  )`
const TAKEN = "(held.counts AND held.same > 0 AND NOT held.newer AND NOT (held.state = 'no_answer' AND held.answered))"

interface HeldTest {
  i: number
  secret_id: string | null
  where_kind: string | null
  files: number
  same: number
  newer: number
  taken: number
}

function whyLeft(report: TestReport, held: HeldTest): string {
  if (!held.secret_id) return 'no such key in that app'
  if (!held.files) return held.where_kind === 'file' ? 'that key has no file of that environment' : IN_CLOUDFLARE
  if (!held.same) return 'the test was of another value than the file holds'
  if (held.newer) return 'it is older than the test held'
  if (report.state === 'no_answer') return 'no answer does not replace works or refused'
  return 'another report in this call is as new or newer'
}

/**
 * The daily test reports what providers said of the values in key files. It writes the test of files on record and
 * nothing else, and names every report it left out. The answer, History's lines and the update are one batch, so of
 * two equal calls at once the second finds the test held and writes no line.
 */
export async function keyTests(request: Request, env: Env, actor: string): Promise<Response> {
  const { tests } = await readBody(request)
  if (!Array.isArray(tests) || tests.length > MAX_REPORTS) throw new BadRequest(`tests are a list of at most ${MAX_REPORTS}`)
  const reasons = new Map<number, string>()
  const reports = new Map<number, TestReport>()
  const best = new Map<string, TestReport>()
  const valueOf = (report: TestReport) => [report.app, report.key, report.env, report.fingerprint].join(' ')
  tests.forEach((item: unknown, i) => {
    try {
      const report = cleanReport(item)
      reports.set(i, report)
      const other = best.get(valueOf(report))
      if (!other || counts(report, other)) best.set(valueOf(report), report)
    } catch (refusal) {
      if (!(refusal instanceof BadRequest)) throw refusal
      reasons.set(i, refusal.message)
    }
  })
  const order = [...reports.keys()]
  const sent = JSON.stringify([...reports.values()].map((report) => {
    const first = best.get(valueOf(report))!
    return { ...report, counts: report.state === first.state && report.at === first.at ? 1 : 0 }
  }))
  const { results: providers } = await env.DB.prepare('SELECT DISTINCT provider FROM secrets WHERE provider IS NOT NULL').all<{ provider: string }>()
  const names = JSON.stringify(Object.fromEntries(providers.map(({ provider }) => [provider, providerName(provider)])))
  const [held] = await env.DB.batch<HeldTest>([
    env.DB.prepare(`${HELD_TESTS} SELECT i, secret_id, where_kind, files, same, newer, ${TAKEN} AS taken FROM held`).bind(sent),
    // One line per key and environment. MIN picks the row the other columns come from: refused before works.
    env.DB
      .prepare(
        `${HELD_TESTS} INSERT INTO pushes (secret_id, name, app_name, env, action, state, detail, actor, at)
         SELECT secret_id, name, app_name, env, 'test', CASE MIN(state) WHEN 'refused' THEN 'failed' ELSE 'ok' END,
                CASE state WHEN 'refused' THEN 'Refused by ' || COALESCE((SELECT n.value FROM json_each(?) n WHERE n.key = held.provider), 'the provider')
                           ELSE 'Works again' END, ?, ?
           FROM held WHERE ${TAKEN} AND ((state = 'refused' AND NOT refused) OR (state = 'works' AND refused))
          GROUP BY secret_id, env`,
      )
      .bind(sent, names, actor, now()),
    env.DB
      .prepare(
        `${HELD_TESTS} UPDATE places SET test_state = held.state, test_at = held.at FROM held
          WHERE ${TAKEN} AND places.secret_id = held.secret_id AND places.env = held.env
            AND places.fingerprint = held.fingerprint AND places.machine <> 'cloudflare'`,
      )
      .bind(sent),
  ])
  for (const row of held.results) {
    const i = order[row.i]
    if (!row.taken) reasons.set(i, whyLeft(reports.get(i)!, row))
  }
  const left = tests.flatMap((item: unknown, i) => {
    const reason = reasons.get(i)
    if (!reason) return []
    const given = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
    return [{ app: cleanText(given.app, 63), key: cleanText(given.key, 63), env: cleanText(given.env, 63), reason }]
  })
  return json({ taken: tests.length - left.length, left })
}
