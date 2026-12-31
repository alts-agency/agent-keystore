import { computed, effectScope, shallowReactive, shallowRef, watch, type EffectScope } from 'vue'
import { THIS_COMPUTER } from '../../shared/own'
import { providerName } from '../../shared/providers'
import { ENV_LABEL, ENVS, type TargetEnv } from '../../shared/types'
import { api } from './api'
import { onComputer } from './computer'
import type { ConsoleKey } from './console-types'
import { asksFor, cardRow, isOpen, keepBefore, printsIn, refusalOf } from './refused'
import { createReplace, type Replace } from './replace'
import { actions, requests, unread } from './requests'
import type { DeskRequest, ReplaceGroup } from './request-types'
import { joined, saveWords, unfinished } from './saving'
import { state as store } from './store'
import { forget, setValue, valueOf } from './typed'

// The cards on Home: one per new-key ask, one per agent's replace group, and under them one per refused key. A card outlives
// the Worker's list where it still has something to say, and lives here so that looking at another page does not lose it.

export interface Card {
  id: string
  /** A new ask's row, or the first of a group's. */
  req: DeskRequest
  /** The replace itself, for a group and for a refused key. */
  page: Replace | null
  /** The key, on a refused key's card and on the replace page's own: nobody asked for that one. */
  keyId?: string
}

export function whereLine(places: Pick<ReplaceGroup['places'][number], 'env' | 'machine'>[]): string {
  const cloud = joined(ENVS.filter((env) => places.some((p) => p.env === env && p.machine === 'cloudflare')).map((env) => ENV_LABEL[env]))
  const files = places.filter((p) => p.machine !== 'cloudflare').flatMap((p) => (p.machine === 'both' ? ['laptop', 'desktop'] : [p.machine]))
  const machines = joined([...new Set(files)].map((machine) => (machine === THIS_COMPUTER ? machine : `the ${machine}`)))
  const line = [cloud && `Cloudflare for ${cloud}`, machines && `files on ${machines}`].filter(Boolean).join(', ')
  return line.charAt(0).toUpperCase() + line.slice(1)
}

const cards = shallowReactive<Card[]>([])
const scopes = new Map<string, EffectScope>()
/** Put away here; the Worker's list may still hold it. */
const put = new Set<string>()
/** Every refused key's card, one an agent's ask stands in for included: that one keeps its paste and comes back. */
const fixes = shallowReactive<Card[]>([])
/** Refused keys he put off, until the page is loaded again. */
const later = new Set<string>()
/** The last refused card an ask took the place of: Home moves the focus with it, into the box only when that is for the same key. */
const handed = shallowRef<{ from: string; to: string; box: boolean } | null>(null)
let made = 0

/** A new key's own state; a run-out or cancelled ask has no box. */
function phase(card: Card): 'form' | 'saving' | 'failed' | 'saved' | 'cancelled' | 'expired' {
  return card.req.state === 'waiting' ? 'form' : card.req.state
}

const hasBox = (card: Card) => (card.page ? card.page.phase === 'form' : ['form', 'failed'].includes(phase(card)))
const needs = (card: Card) => (card.keyId ? !card.page!.settled || !!card.page!.refusal : card.page ? ['form', 'failed'].includes(card.page.phase) : hasBox(card))
const refused = (card: Card) => card.req.state === 'saved' && card.req.result?.tested === 'refused'
/** It has something to say until the owner presses Done, listed or not. */
const stays = (card: Card) => (card.page ? card.page.phase !== 'unread' : refused(card))

function field(card: Card): string {
  return card.req.fields[0]!.name
}

function remove(card: Card): void {
  const at = cards.indexOf(card)
  if (at >= 0) cards.splice(at, 1)
  scopes.get(card.id)?.stop()
  scopes.delete(card.id)
  if (card.page) card.page.value = ''
  else forget(card.id)
}

function sync(): void {
  const rows = requests.visible.value
  const listed = new Map<string, DeskRequest>()
  for (const row of rows) {
    // The owner's own replace was asked by nobody: its place is the key's replace page.
    if (row.group_id && row.why === null) continue
    const id = row.group_id ?? row.id
    if (!listed.has(id)) listed.set(id, row)
  }
  // Before the keys are read again: what the place held until this save.
  for (const row of rows) if (row.state === 'saved' && row.result?.tested === 'refused' && unread(row)) keepOld(row)
  for (const [id, req] of listed) {
    const card = cards.find((c) => c.id === id)
    if (card) {
      if (card.req !== req) card.req = req
      continue
    }
    if (put.has(id)) continue
    let page: Replace | null = null
    if (req.group_id) {
      const group = requests.groups.value.find((g) => g.id === id)
      // A deleted key's group has no facts left to show.
      if (!group) continue
      const scope = effectScope(true)
      page = scope.run(() => createReplace(group.secret_id, id))!
      scopes.set(id, scope)
    }
    cards.push(shallowReactive<Card>({ id, req, page }))
  }
  for (const card of cards.filter((c) => !c.keyId)) {
    card.page?.sync()
    if (!listed.has(card.id) && !stays(card) && !card.page?.busy) remove(card)
  }
  for (const id of put) if (!listed.has(id)) put.delete(id)
  syncRefused()
}

function keepOld(row: DeskRequest): void {
  const key = store.keys.find((k) => asksFor(k, [row]).length)
  if (key) keepBefore(key.id, row, printsIn(key, store.data?.secrets.find((s) => s.id === key.id) ?? null, row.env.toLowerCase() as TargetEnv))
}

function addRefused(key: ConsoleKey): void {
  // Never the id of the card before it: that one has dissolved.
  const id = `refused-${++made}`
  const scope = effectScope(true)
  const asked = () => openAsks(key).length > 0
  scopes.set(id, scope)
  const page = scope.run(() => createReplace(key.id, null, { asked }))!
  fixes.push(shallowReactive<Card>({ id, req: cardRow(id, key, page.refusal), page, keyId: key.id }))
}

function removeRefused(card: Card): void {
  fixes.splice(fixes.indexOf(card), 1)
  scopes.get(card.id)?.stop()
  scopes.delete(card.id)
  card.page!.value = ''
}

const askId = (r: DeskRequest) => r.group_id ?? r.id
const openAsks = (key: ConsoleKey) => asksFor(key).filter((r) => isOpen(r) && !put.has(askId(r)))

/** The ask has a box for a place that what he pasted is meant for. */
const fits = (card: Card, page: Replace) => hasBox(card) && (card.page ? card.page.places.some((p) => p.ticked && page.wants(p.env)) : page.wants(card.req.env))
function passOn(page: Replace, card: Card): void {
  if (!page.value || waiting.value(card)) return
  waiting.type(card, page.value)
  page.value = ''
}

/** An agent's ask takes the card's place. What he pasted goes along only into a box for the environment that was refused. */
function handOver(card: Card, asks: DeskRequest[]): void {
  const page = card.page!
  const theirs = cards.filter((c) => !c.keyId && asks.some((r) => askId(r) === c.id))
  const same = theirs.find((c) => fits(c, page))
  if (same) passOn(page, same)
  const to = same ?? theirs[0]
  if (to && cards.includes(card)) handed.value = { from: card.id, to: to.id, box: !!same }
}

function syncRefused(): void {
  const secrets = new Map(store.data?.secrets.map((secret) => [secret.id, secret]))
  for (const key of store.keys) {
    if (!later.has(key.id) && refusalOf(key, secrets.get(key.id) ?? null) && !fixes.some((c) => c.keyId === key.id)) addRefused(key)
  }
  // A saved card still on screen gives way to a new refusal: a new card, as the old one may be dissolving.
  for (const card of [...fixes]) {
    card.page!.sync()
    if (!card.page!.renewed) continue
    removeRefused(card)
    addRefused(card.page!.key!)
    handed.value = { from: card.id, to: fixes.at(-1)!.id, box: false }
  }
  const shown = [...fixes].filter((card) => {
    const page = card.page!
    page.sync()
    const { key } = page
    // The ask that stood in for it gave its Worker the key, so there is nothing left to come back for.
    if (page.quiet && !cards.includes(card)) {
      removeRefused(card)
      return false
    }
    // A save that runs is finished first, and what became of it is read before the card leaves.
    if (page.busy || (key && (page.phase === 'saving' || page.settled))) return true
    if (!key || (!page.refusal && !page.value && !page.owing)) {
      removeRefused(card)
      return false
    }
    // An agent's card still pushes to a Worker of this key.
    if (cards.some((c) => !c.keyId && c.page?.busy && c.page.key?.id === key.id)) return false
    const asks = openAsks(key)
    if (asks.length) handOver(card, asks)
    // Its own replace is over, so a paste that no box took has no place to go.
    if (page.ended) page.value = ''
    if (!asks.length) return !asksFor(key).some(unread)
    // It comes back with its box open, not with what became of an earlier save.
    if (page.phase === 'done' || page.phase === 'ended') page.reopen()
    return false
  })
  const now = [...cards.filter((c) => !c.keyId), ...shown]
  if (now.length !== cards.length || now.some((card, i) => card !== cards[i])) cards.splice(0, cards.length, ...now)
}
watch([requests.visible, requests.groups], sync)
watch([() => store.keys, () => store.data, () => [...cards.filter((c) => !c.keyId && c.page), ...fixes].map((c) => `${c.page!.busy} ${!!c.page!.value}`).join()], syncRefused)

export const waiting = {
  cards,
  /** The last card that gave its place to an ask. */
  handed,
  /** Exactly one box waits, so it may take the focus and a Ctrl+V. */
  alone: computed(() => cards.filter(hasBox).length === 1),
  needing: computed(() => cards.filter(needs).length),
  /** The keys that have a refused card, one an ask stands in for included. */
  refused: computed(() => new Set(fixes.map((card) => card.keyId!))),
  phase,
  value: (card: Card) => (card.page ? card.page.value : valueOf(card.id, field(card))),
  type(card: Card, value: string): void {
    if (card.page) card.page.value = value
    else setValue(card.id, field(card), value)
  },
  /** Why a new key did not save. */
  fault(card: Card): string | null {
    if (card.req.state !== 'failed') return null
    return saveWords(card.req.error ?? unfinished, card.req.where === 'cloudflare' ? 'cloudflare' : undefined)
  },
  save: (card: Card) => actions.save(card.req),
  /** What became of a new ask that has ended. */
  words(card: Card): string {
    const { state, result, asked_by, expires_at, provider } = card.req
    const agent = asked_by.agent || 'your agent'
    if (state === 'cancelled') return `Cancelled. Nothing was saved, and ${agent} knows.`
    if (state === 'expired') {
      const at = new Date(expires_at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
      return `Time ran out at ${at}. If you still want to add this key, ask ${agent} to send it again.`
    }
    const on = providerName(provider) ?? 'The provider'
    if (result?.tested === 'refused') return `Saved, but ${on} refused it. Check that you copied the whole key.`
    if (result?.tested === 'works') return `Saved. ${on} accepts it.`
    return onComputer() ? 'Saved. Not tested.' : 'Saved. This key cannot be tested here.'
  },
  /** A plain saved or cancelled card goes by itself. */
  leaves(card: Card): boolean {
    if (card.page) return card.page.quiet
    return card.req.state === 'cancelled' || (card.req.state === 'saved' && !refused(card))
  },
  async cancel(card: Card): Promise<void> {
    await (card.page ? card.page.cancel() : actions.cancel(card.id))
  },
  /** A card that has left, by itself or by Done or Dismiss. A group goes through its own route. */
  async dismiss(card: Card): Promise<void> {
    if (card.keyId) {
      // Done with a save: a key that is refused in another place still has its card. Else he said Later, which puts off only a key that is refused.
      if (!card.page!.settled && card.page!.refusal) later.add(card.keyId)
      removeRefused(card)
      return syncRefused()
    }
    put.add(card.id)
    remove(card)
    syncRefused()
    if (!card.page) {
      if (card.req.state === 'failed' || card.req.state === 'expired') return actions.dismiss(card.id)
      return actions.leave(card.id)
    }
    // The Worker dismisses only an ended group, so a failed one is ended first.
    await api.dismissGroup(card.id).catch(async () => {
      await api.cancelGroup(card.id).catch(() => {})
      await api.dismissGroup(card.id).catch(() => {})
    })
  },
  /** Ctrl+V with the focus elsewhere lands when exactly one box waits. */
  paste(text: string): boolean {
    const open = cards.filter(hasBox)
    if (open.length !== 1 || !text.trim()) return false
    waiting.type(open[0]!, text.trim())
    return true
  },
  /** A paste kept with a card that is not shown counts too. */
  dirty: () => [...cards, ...fixes].some((card) => !!waiting.value(card)),
  /** He left the page: what he typed goes. */
  drop(): void {
    for (const card of [...cards, ...fixes]) {
      if (card.page) card.page.value = ''
      else forget(card.id)
    }
  },
  reset(): void {
    for (const card of [...cards]) if (!card.keyId) remove(card)
    for (const card of [...fixes]) removeRefused(card)
    cards.splice(0)
    put.clear()
    later.clear()
  },
}

/**
 * A key's Replace page: his own replace, or the card of the first open ask an agent has for the key, the same one Home has.
 * That card is kept once it is shown, until he is finished with it. What he pasted goes along into a box for a place he
 * ticked, else it waits here. While his own replace has something to tell him it stays, and the ask waits for `Paste again`
 * or for the next opening. Nothing here makes or ends a request but Save.
 */
export function createReplacePage(keyId: string) {
  const asks = () => {
    const key = store.keys.find((k) => k.id === keyId)
    return key ? openAsks(key) : []
  }
  const own = createReplace(keyId, null, { asked: () => asks().length > 0, page: true })
  /** His own replace as a card. It is not one of Home's, so `dismiss` never gets it. What it says of a refusal follows each read of the keys. */
  const mine = computed((): Card | null => {
    const id = `replace-${keyId}`
    return own.key ? { id, req: cardRow(id, own.key, own.refusal), page: own, keyId } : null
  })
  const card = shallowRef<Card | null>(null)
  const asked = computed(() => {
    const ids = new Set(asks().map(askId))
    return cards.find((c) => ids.has(c.id)) ?? null
  })
  function take(): void {
    if (!asked.value || card.value) return
    if (fits(asked.value, own)) passOn(own, asked.value)
    card.value = asked.value
  }
  watch([asked, () => own.telling], () => !own.telling && take(), { immediate: true })
  return {
    own,
    mine,
    card,
    /** The card has left the console's list by itself, so there is nothing more to do on it. */
    over: computed(() => !!card.value && !cards.includes(card.value)),
    /** He is finished with the card. True when his own paste waited for that: it is put away and his box is back, or the next ask's card. */
    back(): boolean {
      const was = card.value
      if (!was || !own.value) return false
      card.value = null
      if (cards.includes(was)) void waiting.dismiss(was)
      take()
      return true
    },
    /** Done with his own save. Home's card of the same key says the same and waits for the same Done; one that is still refused stays. */
    done(): void {
      const home = fixes.find((c) => c.keyId === keyId)
      if (own.settled && home?.page!.settled) void waiting.dismiss(home)
    },
    dirty: () => !!own.value || (!!card.value && !!waiting.value(card.value)),
    /** He left the page: what he pasted goes. */
    drop(): void {
      own.leave()
      if (card.value) waiting.type(card.value, '')
    },
  }
}
