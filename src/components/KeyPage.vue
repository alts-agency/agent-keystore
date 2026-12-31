<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { ArrowLeft, Bot, ChevronRight, CircleQuestionMark, Cloud, ShieldAlert, ShieldCheck, ShieldX, Trash2, TriangleAlert, type LucideIcon } from 'lucide-vue-next'
import type { ApiSecret } from '../../shared/types'
import { envName } from '../../shared/types'
import { madeAt, providerUrl, whoReads } from '../../shared/expiry'
import { leaveKey, renameSecret, state, type PushEnv } from '@/lib/store'
import type { ConsoleKey, TestVerdict } from '@/lib/console-types'
import { onMachine, projectName, testColour, testWord } from '@/lib/keys'
import { canCopy, day, endLine, findLine, headline, placeLines, problems, replaceable } from '@/lib/keypage'
import { pushButton } from '@/lib/push'
import { fullDate, relative } from '@/lib/format'
import EnvTag from '@/components/EnvTag.vue'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Input } from '@/components/ui/input'

// One key. Reading order: what it does, its name and the two actions; then one panel with its state, places and end, what is
// wrong, the facts and a line per place; and under one closed line what only an agent needs.
const props = defineProps<{ keyRow: ConsoleKey | undefined; secret: ApiSecret | null }>()
const emit = defineEmits<{ (e: 'copy' | 'remove', secret: ApiSecret): void; (e: 'replace'): void; (e: 'push', env: PushEnv): void }>()

const wrong = computed(() => (props.keyRow ? problems(props.keyRow, props.secret, state.data?.activity) : []))
const top = computed(() => (props.keyRow ? headline(props.keyRow, props.secret) : null))
const end = computed(() => endLine(props.keyRow?.details))
const lines = computed(() => (props.keyRow ? placeLines(props.keyRow, props.secret).map((l) => ({ ...l, push: pushButton(props.keyRow!, l.id) })) : []))
/** One width for the icons of every line, so that the texts stand in one column. */
const iconColumn = computed(() => (lines.value.some((l) => l.icons.length > 1) ? '40px' : '18px'))
const SHIELD: Partial<Record<TestVerdict, LucideIcon>> = { works: ShieldCheck, refused: ShieldX, no_answer: ShieldAlert }
const PANEL = 'rounded-lg border bg-card'
const TERM = 'text-xs text-faint'
const THUMB = 'max-md:min-h-11'

// Opening a key removes what had the focus: it goes to the page's name as soon as there is one, so a screen reader says
// where it is.
const heading = useTemplateRef<HTMLHeadingElement>('heading')
watch(heading, (el) => el?.focus({ preventScroll: true }))

/** What only an agent needs: a heading and its lines. A line with nothing to say is left out. */
const agentRows = computed<[string, string[]][]>(() => {
  const k = props.keyRow
  if (!k) return []
  const s = props.secret
  const files = k.places.filter((p) => p.kind === 'file' || p.kind === 'env_file')
  const rows: [string, (string | null | undefined | false)[]][] = [
    ['Find it', [findLine(k)]],
    ['Fingerprint', [...k.places.map((p) => p.fingerprint && `${envName(p.env)}, ${p.where_at}: ${p.fingerprint}`), s && s.length > 0 && `Latest: ${s.fingerprint}, ${s.length} characters`]],
    ['Names in the store and in the Worker', s?.envs.map((e) => e.storeName && `${envName(e.env)}: ${e.binding ?? s.name}, ${e.storeName}`) ?? []],
    ['File', files.map((p) => `${p.where_at} (${onMachine(p)})`)],
    ['Who reads it', [whoReads(k.details)]],
    ['Where it was made', [providerUrl(k.details) ? null : madeAt(k.details)]],
    ['Provider', [k.provider && [k.provider, s?.providerRef].filter(Boolean).join(', ')]],
    ['Last test said', [k.test.detail]],
    ['Check address', [s?.testRecipe && `${s.testRecipe.method} ${s.testRecipe.url}`]],
    ['Copied from', [s?.clonedFrom]],
    ['Added', [day(k.created_at)]],
    ['Changed', [day(k.updated_at)]],
    ['Last saved', [s?.pushedAt && fullDate(s.pushedAt)]],
    ['Last replaced', [s?.replacedAt && fullDate(s.replacedAt)]],
    ['Pages', [s?.kind === 'pages' && 'A new key takes effect at the next deployment.']],
  ]
  return rows.map(([term, lines]): [string, string[]] => [term, lines.filter((l): l is string => !!l)]).filter(([, lines]) => lines.length)
})
/** Sentences and dates; everything else a machine produced, and is set in mono. */
const PROSE = ['Who reads it', 'Last test said', 'Added', 'Changed', 'Last saved', 'Last replaced', 'Pages']
const pastes = computed(() => props.secret?.envs.flatMap((e) => (e.paste ? [{ env: envName(e.env), line: e.paste }] : [])) ?? [])

const label = ref('')
watch(() => props.secret?.id, () => (label.value = props.secret?.label ?? ''), { immediate: true })

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    /* the line can be selected by hand */
  }
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <!-- The scenery is brightest behind the top of the page: its words stand on their own ground. -->
    <div class="-mx-3 -my-2 flex flex-col gap-3 rounded-lg bg-background/85 px-3 py-2">
      <a
        href="/"
        :class="THUMB"
        class="inline-flex min-h-8 min-w-11 items-center gap-2 self-start text-[13px] text-muted hover:text-foreground"
        @click.exact.prevent="leaveKey"
      >
        <ArrowLeft class="size-[15px]" aria-hidden="true" />Home
      </a>

      <div v-if="keyRow && top" class="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div class="min-w-0 flex-1 basis-[300px]">
          <h1 ref="heading" tabindex="-1" class="text-[19px] leading-7 font-semibold break-words outline-none">{{ top.what }}</h1>
          <p v-if="top.what !== keyRow.key" class="mono mt-1 text-xs break-all text-muted">{{ keyRow.key }}</p>
        </div>
        <div v-if="replaceable(keyRow, secret)" class="flex flex-wrap gap-2">
          <Button v-if="secret" variant="ghost" :class="THUMB" class="text-muted hover:text-foreground" @click="emit('remove', secret)"><Trash2 />Delete</Button>
          <Button :class="THUMB" @click="emit('replace')">Replace the key</Button>
        </div>
      </div>
    </div>

    <template v-if="!keyRow">
      <template v-if="state.keysError">
        <h1 ref="heading" tabindex="-1" class="text-[19px] leading-7 font-semibold outline-none">This key did not load</h1>
        <Alert variant="warn" role="alert"><AlertDescription>{{ state.keysError }}</AlertDescription></Alert>
      </template>
      <div v-else :class="PANEL" class="px-4 py-8 text-center">
        <h1 ref="heading" tabindex="-1" class="outline-none">This key is not in Keystore any more.</h1>
        <Button variant="outline" :class="THUMB" class="mt-4" @click="leaveKey">Back to Home</Button>
      </div>
    </template>

    <template v-else-if="top">
      <section :class="PANEL" class="overflow-hidden">
        <div class="flex flex-wrap items-center gap-x-8 gap-y-3 p-4 text-[15px]">
          <p class="flex items-center gap-2 text-[17px] font-semibold max-sm:w-full" :style="{ color: testColour(top.verdict) }">
            <component :is="SHIELD[top.verdict]" v-if="SHIELD[top.verdict]" class="size-5 shrink-0" aria-hidden="true" />{{ top.words }}
          </p>
          <p class="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span v-for="kept in top.kept" :key="kept.id" class="inline-flex items-center gap-2">
              <component :is="kept.icon" class="size-[18px] shrink-0 text-muted" aria-hidden="true" />{{ kept.label }}
            </span>
            <span v-if="!top.kept.length" class="inline-flex items-center gap-2">
              <CircleQuestionMark class="size-[18px] shrink-0 text-muted" aria-hidden="true" />No place recorded
            </span>
          </p>
          <p :class="end.warn ? 'text-warn' : ''">{{ end.text }}</p>
        </div>

        <div v-if="wrong.length" role="alert" class="border-t border-warn/50 bg-[color-mix(in_oklab,var(--color-warn)_10%,var(--color-canvas))] p-4">
          <ul class="flex flex-col gap-2">
            <li v-for="sentence in wrong" :key="sentence" class="flex gap-3">
              <TriangleAlert class="mt-0.5 size-4 shrink-0 text-warn" aria-hidden="true" /><span class="min-w-0 text-balance break-words">{{ sentence }}</span>
            </li>
          </ul>
        </div>

        <dl class="grid gap-4 border-t p-4 sm:grid-cols-3">
          <div class="min-w-0">
            <dt :class="TERM">Project</dt>
            <dd class="break-words">{{ projectName(state.apps, keyRow.app) }}</dd>
          </div>
          <div v-if="secret && secret.length > 0 && secret.preview" class="min-w-0">
            <dt :class="TERM">Starts and ends</dt>
            <dd class="mono break-all">{{ secret.preview }}</dd>
          </div>
          <p v-if="keyRow.paid" class="self-end text-muted">Costs money when used</p>
        </dl>

        <ul v-if="lines.length" class="px-4" :style="{ '--icons': iconColumn }">
          <li
            v-for="l in lines"
            :key="l.id"
            class="grid grid-cols-[var(--icons)_minmax(0,1fr)] items-center gap-x-3 gap-y-1 border-t py-3 sm:grid-cols-[var(--icons)_104px_minmax(0,1fr)_fit-content(40%)]"
          >
            <span class="flex gap-1"><component :is="icon" v-for="(icon, i) in l.icons" :key="i" class="size-[18px] shrink-0 text-muted" aria-hidden="true" /></span>
            <span><EnvTag :env="l.env" /></span>
            <p class="col-start-2 min-w-0 text-[13px] break-words sm:col-start-auto">{{ l.kind }}. <span class="text-muted">{{ l.how }}</span></p>
            <p
              class="col-start-2 flex items-center gap-2 text-[13px] sm:col-start-auto"
              :style="{ color: testColour(l.test.state) }"
              :title="l.recordedAt ? `Recorded ${relative(l.recordedAt)}` : undefined"
            >
              <component :is="SHIELD[l.test.state]" v-if="SHIELD[l.test.state]" class="size-[15px] shrink-0" aria-hidden="true" />
              <span v-if="l.pushedAt" class="text-balance">Pushed {{ relative(l.pushedAt) }}</span>
              <span v-else class="text-balance">{{ testWord(l.test.state) }}<template v-if="l.test.at">, {{ relative(l.test.at) }}</template></span>
            </p>
            <!-- Quiet once Cloudflare has the file's key: another Worker may need it too. -->
            <Button
              v-if="l.push"
              :variant="l.push.again ? 'ghost' : 'outline'"
              :class="[THUMB, l.push.again && 'text-muted hover:text-foreground max-sm:-ml-4 sm:-mr-4']"
              class="col-start-2 justify-self-start sm:col-span-full sm:justify-self-end"
              :aria-label="l.push.spoken"
              @click="emit('push', l.push.env)"
            >
              <template v-if="l.push.again">Push again</template><template v-else><Cloud />Push to Cloudflare</template>
            </Button>
          </li>
        </ul>
      </section>
      <Button v-if="secret && canCopy(secret)" variant="outline" :class="THUMB" class="self-start" @click="emit('copy', secret)">Use in another project</Button>

      <details class="group mt-2 border-t pt-2 open:rounded-lg open:border open:bg-card open:px-4 open:pt-1">
        <summary :class="THUMB" class="flex min-h-9 cursor-pointer list-none items-center gap-2 text-[13px] text-muted hover:text-foreground">
          <Bot class="size-[15px]" aria-hidden="true" />Details for agents<ChevronRight class="size-[15px] group-open:rotate-90" aria-hidden="true" />
        </summary>
        <dl class="grid gap-x-4 gap-y-1 py-3 text-[13px] sm:grid-cols-[180px_minmax(0,1fr)] sm:gap-y-3">
          <template v-for="[term, lines] in agentRows" :key="term">
            <dt :class="TERM" class="max-sm:mt-2">{{ term }}</dt>
            <dd class="min-w-0 break-words" :class="PROSE.includes(term) ? '' : 'mono break-all'"><p v-for="text in lines" :key="text">{{ text }}</p></dd>
          </template>
          <template v-if="providerUrl(keyRow.details)">
            <dt :class="TERM" class="max-sm:mt-2">Where it was made</dt>
            <dd class="min-w-0 break-all"><a class="mono underline max-md:inline-flex max-md:min-h-11 max-md:items-center" :href="providerUrl(keyRow.details)!" target="_blank" rel="noreferrer">{{ providerUrl(keyRow.details) }}</a></dd>
          </template>
          <template v-if="pastes.length">
            <dt :class="TERM" class="max-sm:mt-2">Wrangler lines</dt>
            <dd class="min-w-0">
              <p class="text-muted">Paste into the wrangler config, under <span class="mono">secrets_store_secrets</span>, or the next deploy takes the key away from the Worker.</p>
              <div v-for="paste in pastes" :key="paste.line" class="mt-2 flex items-start gap-2" data-paste>
                <code class="mono min-w-0 flex-1 rounded-md bg-[#06080a] px-2 py-1 text-xs break-all select-all">{{ paste.line }}</code>
                <Button variant="outline" size="sm" :class="THUMB" :aria-label="`Copy the ${paste.env} line`" @click="copy(paste.line)">Copy</Button>
              </div>
            </dd>
          </template>
          <template v-if="secret">
            <dt :class="TERM" class="max-sm:mt-2"><label for="key-label">Your name for it</label></dt>
            <dd>
              <form class="flex gap-2" @submit.prevent="renameSecret(secret.id, { label: label.trim() || null })">
                <Input id="key-label" v-model="label" :placeholder="secret.name" autocomplete="off" class="max-md:h-11" />
                <Button type="submit" variant="outline" :class="THUMB" :disabled="label === (secret.label ?? '')">Save</Button>
              </form>
            </dd>
          </template>
        </dl>
      </details>
    </template>
  </div>
</template>
