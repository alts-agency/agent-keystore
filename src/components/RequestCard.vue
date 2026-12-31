<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Check, ExternalLink, LoaderCircle, ShieldAlert, ShieldCheck, ShieldX } from 'lucide-vue-next'
import type { TargetEnv } from '../../shared/types'
import { providerName } from '../../shared/providers'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import EnvTag from '@/components/EnvTag.vue'
import KeyBox from '@/components/KeyBox.vue'
import ElsewhereRow from '@/components/ElsewhereRow.vue'
import ReplaceSteps from '@/components/ReplaceSteps.vue'
import { useKeepFocus } from '@/lib/focus'
import { expiryLine } from '@/lib/keypage'
import { ownTests, testColour, testLines } from '@/lib/keys'
import { waiting, whereLine, type Card } from '@/lib/waiting'

// One ask, top to bottom: what is asked, who asks and why, the current key if there is one, the step at the provider,
// one box, and what became of it. A key its provider refused is the same card: nobody asked for it, and no time runs.
// `alone`: it is all there is on the key's replace page, so its heading is the page's and its box is what he came for. The
// slot `box` is what that page shows in the place of the steps until it knows what belongs there.
const props = defineProps<{ card: Card; now: number; solo: boolean; alone?: boolean }>()
/** `open`: to the key's page. `leave`, only when `alone`: he is finished with it, and the page puts it away. */
const emit = defineEmits<{ open: []; leave: [] }>()
const PILL = 'rounded-md border px-2 py-0.5 text-xs'
const THUMB = 'max-md:min-h-11'
const TERM = 'text-xs text-faint'

const r = computed(() => props.card.req)
const page = computed(() => props.card.page)
/** The current key: from an agent's group, or for a refused key as the console lists it. */
const facts = computed(() => {
  const p = page.value
  const provider = p?.provider.name ?? 'the provider'
  if (p?.fix) {
    const { key, secret } = p
    if (!key) return null
    return { short: secret?.length ? secret.preview : null, places: key.places, details: key.details, tests: testLines(key.test, ownTests(key, secret), provider, true) }
  }
  const group = p?.group
  return group ? { ...group, tests: testLines(group.test, group.places, provider) } : null
})
const tags = computed(() => (page.value?.fix ? (page.value.refusal?.envs ?? []) : page.value ? [] : [r.value.env.toLowerCase() as TargetEnv]))
const phase = computed(() => (page.value ? page.value.phase : waiting.phase(props.card)))
const running = computed(() => ['form', 'saving', 'failed', 'stuck'].includes(phase.value))
const boxed = computed(() => (page.value ? phase.value === 'form' : phase.value === 'form' || phase.value === 'failed'))
const left = computed(() => {
  const s = Math.ceil(Math.max(0, r.value.expires_at - props.now))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
})
const soon = computed(() => r.value.expires_at - props.now <= 120)
const provider = computed(() => page.value?.provider.name ?? providerName(r.value.provider))
const providerPage = computed(() => (r.value.provider_page?.startsWith('https://') ? r.value.provider_page : (page.value?.provider.page ?? null)))
const expiry = computed(() => expiryLine(facts.value?.details))

// ---- the new-key card's own box ----
const fault = ref<string | null>(null)
const value = computed({
  get: () => waiting.value(props.card),
  set: (v: string) => {
    fault.value = null
    waiting.type(props.card, v)
  },
})
const why = computed(() => fault.value ?? (page.value ? null : waiting.fault(props.card)))
async function save() {
  if (!value.value) return
  fault.value = null
  fault.value = await waiting.save(props.card)
}
const savingWords = computed(() => {
  const p = r.value.progress
  return p && /^test/i.test(p.steps[p.done] ?? '') && provider.value ? `Testing it with ${provider.value}` : 'Saving'
})

// ---- a plain saved or cancelled card stays 2 s, dissolves and leaves ----
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)')
const root = ref<HTMLElement | null>(null)
const dissolving = ref(false)
const filterId = `dissolve-${Math.random().toString(36).slice(2, 8)}`
const displace = ref<SVGFEDisplacementMapElement | null>(null)
const threshold = ref<SVGFEColorMatrixElement | null>(null)
let timer = 0
let raf = 0
watch(
  () => waiting.leaves(props.card),
  (leaves) => {
    if (leaves && !timer) timer = window.setTimeout(dissolve, 2000)
  },
  { immediate: true },
)
/** The card leaves, and the focus it held goes to the next card's heading, or the page's. */
function gone() {
  if (props.alone) return emit('leave')
  const el = root.value
  const held = !!el?.contains(document.activeElement)
  const li = el?.closest('li')
  const next = (li?.nextElementSibling ?? li?.previousElementSibling)?.querySelector<HTMLElement>('h2') ?? document.querySelector<HTMLElement>('h1')
  void waiting.dismiss(props.card)
  if (held) void nextTick(() => next?.focus({ preventScroll: true }))
}
useKeepFocus(root, () => phase.value)
// The box, if there is one, takes it from the heading right after.
onMounted(() => props.alone && root.value?.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true }))
function dissolve() {
  const el = root.value
  if (!el) return gone()
  if (REDUCED.matches) {
    el.style.transition = 'opacity 200ms'
    el.style.opacity = '0'
    timer = window.setTimeout(gone, 220)
    return
  }
  dissolving.value = true
  const t0 = performance.now()
  const DURATION = 1000
  const step = (t: number) => {
    const p = Math.min(1, (t - t0) / DURATION)
    const e = p * p * (3 - 2 * p)
    displace.value?.setAttribute('scale', String(e * 70))
    threshold.value?.setAttribute('values', `0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  9 0 0 0 ${(-1 - 8 * e).toFixed(3)}`)
    el.style.transform = `translateY(${-e * 14}px)`
    if (p < 1) raf = requestAnimationFrame(step)
    else gone()
  }
  raf = requestAnimationFrame(step)
}
onBeforeUnmount(() => {
  clearTimeout(timer)
  cancelAnimationFrame(raf)
})
</script>

<template>
  <div ref="root" :class="dissolving ? 'will-change-[filter,transform]' : ''" :style="dissolving ? { filter: `url(#${filterId})` } : undefined">
    <svg v-if="dissolving" class="absolute size-0" aria-hidden="true" focusable="false">
      <filter :id="filterId" x="-25%" y="-25%" width="150%" height="150%" color-interpolation-filters="sRGB">
        <feTurbulence type="fractalNoise" baseFrequency="0.035 0.05" numOctaves="3" seed="4" result="n" />
        <feColorMatrix ref="threshold" in="n" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  9 0 0 0 -1" result="mask" />
        <feDisplacementMap ref="displace" in="SourceGraphic" in2="n" scale="0" xChannelSelector="R" yChannelSelector="G" result="d" />
        <feComposite in="d" in2="mask" operator="in" />
      </filter>
    </svg>

    <article class="rounded-lg border bg-card text-sm" :aria-labelledby="`k-${card.id}`">
      <header class="grid gap-2 p-5">
        <div class="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <component :is="alone ? 'h1' : 'h2'" :id="`k-${card.id}`" tabindex="-1" data-head class="min-w-0 text-[15px] font-semibold break-all">
            <template v-if="page">Replace </template><span class="mono">{{ r.key }}</span>
          </component>
          <div class="flex flex-wrap items-center gap-2">
            <span v-if="running && !page?.taken && !page?.ended && r.expires_at > now" role="timer" :class="[PILL, 'tabular-nums', soon ? 'border-warn/50 text-warn' : 'text-muted']">{{ left }} left</span>
            <EnvTag v-for="env in tags" :key="env" :env="env" />
            <span v-if="r.paid" :class="[PILL, 'border-warn/50 text-warn']" :title="r.cost || undefined">Costs money when used</span>
          </div>
        </div>
        <p class="text-muted">
          For <b class="font-semibold text-foreground">{{ r.project }}</b><template v-if="card.keyId">{{ page?.refusal ? ', refused in its last test' : '' }}</template><template v-else>, asked by {{ r.asked_by.agent || 'your agent' }}<template v-if="r.asked_by.machine"> on the {{ r.asked_by.machine }}</template></template>
        </p>
        <p v-if="running && r.why && !(card.keyId && (page?.taken || page?.ended) && !page.refusal)">{{ r.why }}</p>
      </header>

      <dl v-if="facts" class="grid gap-3 border-t p-5 sm:grid-cols-2" aria-label="Current key">
        <div v-if="facts.short">
          <dt :class="TERM">Current key</dt>
          <dd class="mono break-all">{{ facts.short }}</dd>
        </div>
        <div>
          <dt :class="TERM">Where it lives</dt>
          <dd class="break-words">{{ whereLine(facts.places) || 'No place recorded' }}</dd>
        </div>
        <div>
          <dt :class="TERM">Last test</dt>
          <dd v-for="line in facts.tests" :key="line.text" class="flex items-center gap-2" :style="{ color: testColour(line.state) }">
            <ShieldCheck v-if="line.state === 'works'" class="size-[15px] shrink-0" aria-hidden="true" />
            <ShieldX v-else-if="line.state === 'refused'" class="size-[15px] shrink-0" aria-hidden="true" />
            <ShieldAlert v-else-if="line.state === 'no_answer'" class="size-[15px] shrink-0" aria-hidden="true" />
            {{ line.text }}
          </dd>
        </div>
        <div>
          <dt :class="TERM">Expires</dt>
          <dd :class="expiry.warn ? 'text-warn' : ''">{{ expiry.text }}</dd>
        </div>
      </dl>

      <div class="grid gap-4 border-t p-5">
        <template v-if="boxed && (r.steps.length || providerPage)">
          <ol v-if="r.steps.length" class="grid gap-2">
            <li v-for="(s, i) in r.steps" :key="i" class="flex items-start gap-3">
              <span class="grid size-5 shrink-0 place-items-center rounded-full border border-input text-xs text-muted" aria-hidden="true">{{ i + 1 }}</span>
              <span class="min-w-0 break-words">{{ s }}</span>
            </li>
          </ol>
          <Button v-if="providerPage" as="a" :href="providerPage" target="_blank" rel="noopener noreferrer" variant="outline" :class="THUMB" class="justify-self-start">
            Open {{ provider ?? 'the provider' }} <ExternalLink />
          </Button>
        </template>

        <template v-if="phase === 'stuck'">
          <p v-if="!alone">Keystore cannot change it where it is kept. The key's page says where that is.</p>
          <!-- A key without a recorded place has no row: `Where it lives` has said so. -->
          <div v-else-if="page?.elsewhere.length">
            <ElsewhereRow v-for="p in page.elsewhere" :key="`${p.env} ${p.machine} ${p.where_at}`" :place="p" class="first:border-t-0" />
          </div>
          <div class="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" :class="THUMB" class="text-muted" @click="gone">Later</Button>
            <Button as="a" :href="`/keys/${card.keyId}`" variant="outline" :class="THUMB" @click.exact.prevent="emit('open')">Open the key's page</Button>
          </div>
        </template>

        <slot v-else-if="page" name="box"><ReplaceSteps :page="page" :solo="solo" :alone="alone" @leave="gone" /></slot>

        <form v-else-if="boxed" class="grid gap-4" novalidate @submit.prevent="save">
          <KeyBox
            v-model="value"
            :label="provider ? `New key from ${provider}` : 'New key'"
            hint="Hidden as you paste. Press the eye to check it."
            placeholder="Paste the key here"
            :invalid="!!why"
            :autofocus="solo"
            :polite="!alone"
            :reveal="alone"
          />
          <Alert v-if="why" variant="warn" role="alert"><AlertDescription>{{ why }}</AlertDescription></Alert>
          <div class="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" :class="THUMB" class="text-muted" @click="phase === 'failed' ? gone() : waiting.cancel(card)">{{ phase === 'failed' ? 'Dismiss' : 'Cancel' }}</Button>
            <Button type="submit" :class="THUMB" :disabled="!value">{{ phase === 'failed' ? 'Save again' : 'Save' }}</Button>
          </div>
        </form>

        <p v-else-if="phase === 'saving'" tabindex="-1" data-now class="flex items-center gap-2 text-muted" role="status">
          <LoaderCircle class="size-[15px] animate-spin motion-reduce:animate-none" aria-hidden="true" />{{ savingWords }}
        </p>

        <template v-else>
          <p tabindex="-1" data-now class="flex items-start gap-2" :class="r.state === 'saved' && r.result?.tested === 'refused' ? 'text-bad' : ''" role="status">
            <Check v-if="r.state === 'saved' && r.result?.tested !== 'refused'" class="mt-0.5 size-[15px] shrink-0 text-ok" aria-hidden="true" />{{ waiting.words(card) }}
          </p>
          <Button v-if="!waiting.leaves(card)" :class="THUMB" class="justify-self-end" @click="gone">{{ r.state === 'expired' ? 'Dismiss' : 'Done' }}</Button>
        </template>
      </div>
    </article>
  </div>
</template>
