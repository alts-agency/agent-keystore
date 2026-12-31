<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onBeforeUpdate, onMounted, onUpdated, useTemplateRef, watch } from 'vue'
import { Clock, Search, ShieldAlert, ShieldCheck, ShieldX, TriangleAlert } from 'lucide-vue-next'
import { guard, placeUsed, state, type Box } from '@/lib/store'
import type { ConsoleKey } from '@/lib/console-types'
import { emptyHome } from '@/lib/empty'
import { endingNext, endingRows } from '@/lib/ending'
import { homeOpens } from '@/lib/focus'
import { holdRows, openAt } from '@/lib/inview'
import { homePanel } from '@/lib/home'
import { findRows, grouped, keyRows, testColour, testWord } from '@/lib/keys'
import { requests } from '@/lib/requests'
import { unused, unusedRows } from '@/lib/unused'
import { waiting } from '@/lib/waiting'
import { envName } from '../../shared/types'
import EndingKeys from '@/components/EndingKeys.vue'
import GiveToAgent from '@/components/GiveToAgent.vue'
import KeyPanel from '@/components/KeyPanel.vue'
import Mark from '@/components/Mark.vue'
import RequestCard from '@/components/RequestCard.vue'
import UnusedKeys from '@/components/UnusedKeys.vue'
import { Alert, AlertDescription } from '@/components/ui/alert'

// Home, top to bottom: one card for each ask, then one for each key its provider refused, the keys that end soon, each with Replace (EndingKeys), the search box, then every key as a square under its project (KeyPanel)
// and the keys nothing uses, each with Delete (UnusedKeys).
// With something typed the rows found stand in place of the last two, one per key, what needs him first. A row reads: what it does and
// its name; the project, environments and where it is kept; then what is wrong, the last test and the expiry. The whole row
// opens the key.
/** `box`: the box it was opened from. */
const emit = defineEmits<{ (event: 'open', key: ConsoleKey, box?: Box): void; (event: 'replace', key: ConsoleKey, box: Box): void }>()

const cards = waiting.cards
function openCard(id: string | undefined) {
  const key = state.keys.find((one) => one.id === id)
  if (key) emit('open', key)
}
const all = computed(() => keyRows(state.keys, state.apps, new Date(), state.data))
const panel = computed(() => homePanel(all.value))
const ending = computed(() => endingRows(all.value, waiting.refused.value, state.data?.secrets ?? []))
const idle = computed(() => unusedRows(all.value, state.data?.secrets ?? []))
const searching = computed(() => !!state.keySearch.trim())
const found = computed(() => (searching.value ? findRows(all.value, state.keySearch) : []))
const projects = computed(() => grouped(all.value, found.value))

// ---- what was pasted ----
// Ctrl+V with focus elsewhere still lands when exactly one box waits (the browser's own paste event, no permission).
function onPaste(e: ClipboardEvent) {
  const t = e.target as HTMLElement | null
  // A tick holds the focus after it is pressed and takes no text.
  if (t?.matches('textarea, input:not([type=checkbox]):not([type=radio])')) return
  waiting.paste(e.clipboardData?.getData('text') ?? '')
}
const unload = (event: BeforeUnloadEvent) => {
  if (waiting.dirty()) event.preventDefault()
}
function ask(): boolean {
  if (!waiting.dirty()) return true
  if (!window.confirm('Leave this page? What you pasted will be dropped.')) return false
  waiting.drop()
  return true
}

// ---- the focus ----
const search = useTemplateRef<HTMLInputElement>('search')
const root = useTemplateRef<HTMLElement>('root')
homeOpens()
onMounted(() => {
  guard.ask = ask
  addEventListener('paste', onPaste)
  addEventListener('beforeunload', unload)

  // Before a card's box looks for it: the search box after a delete, else the row he comes back to and the list where it
  // was. Opened any other way the search box gets no focus: a Ctrl+V meant for an ask would show the key in it.
  openAt(root.value!, state.searchNext ? null : state.listPlace)
  if (state.searchNext) search.value?.focus()
  placeUsed()
  state.searchNext = false
})
onBeforeUnmount(() => {
  unused.leave()
  if (guard.ask === ask) guard.ask = null
  removeEventListener('paste', onPaste)
  removeEventListener('beforeunload', unload)
})

// A new read can put a row in another place, and a row that is moved loses the focus.
let held: HTMLElement | null = null
/** The row of a box that held it, and that box's rows as they stood. */
type Held = { box: 'unused' | 'ending'; id: string; rows: string[] }
let heldRow: Held | null = null
const cardOf = (el: HTMLElement) => el.closest<HTMLElement>('[data-card]')?.dataset.card
const rowsShown = (box: Held['box']) => [...root.value!.querySelectorAll<HTMLElement>(`[data-${box}]`)].map((row) => row.dataset[box]!)
onBeforeUpdate(() => {
  const at = document.activeElement
  held = at instanceof HTMLElement && root.value?.contains(at) ? at : null
  const row = held?.closest<HTMLElement>('[data-unused], [data-ending]')?.dataset
  const box = row?.ending ? 'ending' : 'unused'
  heldRow = row ? { box, id: row[box]!, rows: rowsShown(box) } : null
})
onUpdated(() => {
  const was = held
  const row = heldRow
  held = heldRow = null
  const left = was && cardOf(was)
  if (was && left && !cards.some((card) => card.id === left)) void nextTick(() => follow(was, left))
  else if (row && !rowsShown(row.box).includes(row.id)) followRow(row)
  else if (was?.isConnected && document.activeElement === document.body) was.focus({ preventScroll: true })
})
/**
 * The card that held the focus has left by itself. When an ask took its place the focus goes along: into the box when that
 * is for the refused key, else no further than the heading, so that a paste does not land in a box for another one.
 */
function follow(was: HTMLElement, left: string) {
  // A card that dissolved has already given it to the next.
  if (document.activeElement !== was && document.activeElement !== document.body) return
  const { from, to, box } = waiting.handed.value ?? {}
  const next = from === left ? root.value?.querySelector<HTMLElement>(`[data-card="${to}"] ${box ? 'form input:not([type=checkbox])' : '[data-head]'}`) : null
  ;(next ?? document.querySelector<HTMLElement>('h1'))?.focus({ preventScroll: true })
}
/** The same for a row of a box: at once, before the box of an ask that comes now looks whether the focus is free. */
function followRow({ box, id, rows }: Held) {
  if (document.activeElement !== document.body) return
  const heading = document.querySelector<HTMLElement>('h1')
  if (box === 'ending') {
    const row = endingNext(rows, id, rowsShown(box))
    return (root.value?.querySelector<HTMLElement>(`[data-ending="${row}"] button`) ?? heading)?.focus({ preventScroll: true })
  }
  const next = unused.next(rows, id, rowsShown(box))
  const to = typeof next === 'object' ? root.value?.querySelector<HTMLElement>(`[data-unused="${next.row}"] [data-now]`) : next === 'search' ? search.value : null
  ;(to ?? heading)?.focus({ preventScroll: true })
}
// A new read or an ask that comes puts something above the rows he is looking at: they stay where they are, or the card he is in.
watch([() => state.keys, () => cards.map((card) => card.id)], ([keys, ids], [keysBefore, idsBefore]) => {
  if (!root.value || (keys === keysBefore && ids.every((id) => idsBefore.includes(id)))) return
  const card = document.activeElement?.closest<HTMLElement>('[data-card]')
  void holdRows(root.value, card && ids.includes(card.dataset.card!) ? card : null)
})
</script>

<template>
  <div ref="root" class="flex flex-col">
    <TransitionGroup v-if="cards.length" tag="ul" move-class="transition-transform duration-300 ease-out" class="mb-6 flex list-none flex-col gap-4 p-0" aria-label="Keys that need you">
      <li v-for="card in cards" :key="card.id" :data-card="card.id"><RequestCard :card="card" :now="requests.serverNow.value" :solo="waiting.alone.value" @open="openCard(card.keyId)" /></li>
    </TransitionGroup>

    <Alert v-if="state.keysError" variant="warn" role="alert" class="mb-4"><AlertDescription>{{ state.keysError }}</AlertDescription></Alert>

    <template v-if="all.length">
      <EndingKeys v-if="ending.length" :rows="ending" @open="(key) => emit('open', key, 'ending')" @replace="(key) => emit('replace', key, 'ending')" />

      <label class="flex min-h-14 items-center gap-3 rounded-md border border-faint bg-[#0a0d0f] px-3 text-faint focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring">
        <Search class="size-[19px] shrink-0" aria-hidden="true" />
        <span class="sr-only">Find a key</span>
        <input
          ref="search"
          v-model="state.keySearch"
          type="search"
          class="min-h-[54px] min-w-0 flex-1 bg-transparent text-[15px] text-foreground outline-none placeholder:text-faint focus-visible:outline-none [&::-webkit-search-cancel-button]:grayscale"
          placeholder="Find a key"
          autocomplete="off"
        />
      </label>
      <p class="sr-only" role="status"><template v-if="searching">{{ found.length }} {{ found.length === 1 ? 'key' : 'keys' }}</template></p>

      <KeyPanel v-if="!searching" :panel="panel" @open="(key) => emit('open', key)" />
      <UnusedKeys v-if="!searching && idle.length" :rows="idle" @open="(key) => emit('open', key, true)" />

      <section v-for="p in projects" :key="p.id" class="mt-5 flex flex-col gap-2" :aria-label="p.name">
        <!-- The scenery is behind it: the name stands on its own ground. -->
        <h2 class="max-w-full self-start rounded-md bg-background/85 px-2 py-0.5 text-[15px] font-semibold break-words">{{ p.name }}</h2>
        <ul class="overflow-hidden rounded-lg border bg-card">
          <li v-for="r in p.rows" :key="r.key.id" class="border-t first:border-t-0">
            <button
              type="button"
              :data-key="r.key.id"
              class="grid w-full scroll-mt-24 cursor-pointer grid-cols-1 gap-x-6 gap-y-2 px-4 py-3.5 text-left hover:bg-secondary focus-visible:-outline-offset-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,210px)_minmax(0,230px)]"
              @click="emit('open', r.key)"
            >
              <span class="min-w-0">
                <span v-if="r.what" class="line-clamp-2 text-sm font-medium break-words" :title="r.what">{{ r.what }}</span>
                <span class="mono block text-xs break-all" :class="r.what ? 'text-muted' : ''">{{ r.key.key }}</span>
              </span>
              <span class="min-w-0">
                <span class="block truncate text-[13px]" :title="r.project">{{ r.project }}</span>
                <span class="block text-xs text-muted">{{ r.envs.map(envName).join(', ') }}</span>
                <span class="flex flex-wrap gap-x-3 text-xs text-muted">
                  <span v-for="kept in r.kept" :key="kept.label" class="inline-flex items-center gap-2"><component :is="kept.icon" class="size-[15px]" aria-hidden="true" />{{ kept.label }}</span>
                </span>
              </span>
              <span class="flex min-w-0 flex-row flex-wrap items-start gap-x-4 gap-y-1 lg:flex-col">
                <span v-for="warning in r.warnings" :key="warning" class="inline-flex items-center gap-2 text-[12.5px] text-warn">
                  <TriangleAlert class="size-[15px] shrink-0" aria-hidden="true" />{{ warning }}
                </span>
                <span class="inline-flex items-center gap-2 text-[12.5px]" :style="{ color: testColour(r.test.state) }">
                  <ShieldCheck v-if="r.test.state === 'works'" class="size-[15px] shrink-0" aria-hidden="true" />
                  <ShieldX v-else-if="r.test.state === 'refused'" class="size-[15px] shrink-0" aria-hidden="true" />
                  <ShieldAlert v-else-if="r.test.state === 'no_answer'" class="size-[15px] shrink-0" aria-hidden="true" />
                  {{ testWord(r.test.state) }}
                </span>
                <span v-if="r.expiry.warn" class="inline-flex items-center gap-2 text-[12.5px] text-warn">
                  <Clock class="size-[15px] shrink-0" aria-hidden="true" />{{ r.expiry.text }}
                </span>
                <span v-else class="text-xs" :class="r.unknownExpiry ? 'text-faint' : 'text-muted'">{{ r.expiry.text }}</span>
              </span>
            </button>
          </li>
        </ul>
      </section>
      <p v-if="searching && !found.length" class="mt-5 rounded-lg border bg-card px-4 py-8 text-center text-muted">No key matches. Try another word.</p>
    </template>

    <GiveToAgent v-else-if="emptyHome === 'give'" />
    <div v-else-if="emptyHome === 'none'" class="flex flex-col items-center rounded-lg border bg-card px-6 py-16 text-center">
      <Mark :size="40" />
      <p class="mt-4">No keys yet. Agents add a key when a project needs one.</p>
    </div>
  </div>
</template>
