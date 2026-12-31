<script setup lang="ts">
import { computed, ref } from 'vue'
import { Check, ExternalLink, LoaderCircle, X } from 'lucide-vue-next'
import type { Replace } from '@/lib/replace'
import { ENV_LABEL } from '../../shared/types'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import ElsewhereRow from '@/components/ElsewhereRow.vue'
import EnvTag from '@/components/EnvTag.vue'
import KeyBox from '@/components/KeyBox.vue'

// One replace from the box to the last result, on the card of an agent's replace, of a refused key and of the key's replace page.
// `alone`: the card stands on that page, not on Home.
const props = defineProps<{ page: Replace; solo?: boolean; alone?: boolean }>()
/** By Done, Later or Dismiss: he is finished with it. */
const emit = defineEmits<{ leave: [] }>()
const THUMB = 'max-md:min-h-11'

/** He pressed for the box, so it takes the focus also when another card has one. */
const reopened = ref(false)
function reopen() {
  reopened.value = true
  props.page.reopen()
}

type Row = Replace['places'][number] | Replace['workers'][number]
const places = computed(() => props.page.places)
const unsaved = computed(() => places.value.filter((p) => p.status !== 'saved'))
/** A Worker gets the key from its environment's file. One whose file has the new key already has nothing left to choose. */
const choices = computed(() => props.page.workers.filter((w) => !w.filed))
/** The files and the Workers: no Worker is ticked without its file. */
const ticked = computed(() => [...unsaved.value, ...choices.value].filter((p) => p.ticked).length)
const settled = computed(() => [...places.value.filter((p) => p.status === 'saved'), ...props.page.workers.filter((w) => w.filed)])
/** After the end only what it did: the places left out are another ask's by now. */
const results = computed(() => (props.page.ended ? settled.value : [...places.value, ...props.page.workers]))
const idOf = (p: Row) => ('id' in p ? p.id : p.env)
const failed = computed(() => props.page.failed.map(idOf))
/** One Worker can have the key of both environments. */
const spoken = (p: Row) => ('id' in p ? `${p.label}, ${ENV_LABEL[p.env]}` : p.label)
function result(p: Row): { text: string; tone: string } {
  if (p.status === 'saving') return { text: 'Saving', tone: 'text-muted' }
  if (p.status === 'waiting') return { text: 'Waiting', tone: 'text-faint' }
  if (p.unsure) return { text: 'Not confirmed', tone: 'text-warn' }
  if (p.status === 'kept') return { text: 'Keeps the current key', tone: 'text-muted' }
  if (p.status === 'failed') return { text: 'id' in p ? 'Still has the old key' : 'Kept the old key', tone: 'text-warn' }
  if (p.tested === 'refused') return { text: `Saved, but ${props.page.provider.name} refused it`, tone: 'text-bad' }
  return { text: p.tested === 'works' ? 'Works' : 'Saved', tone: 'text-ok' }
}
</script>

<template>
  <div class="grid gap-4">
    <form v-if="page.phase === 'form'" class="grid gap-4" novalidate @submit.prevent="page.save()">
      <KeyBox
        v-model="page.value"
        :label="page.provider.known ? `New key from ${page.provider.name}` : 'New key'"
        :hint="page.hint"
        placeholder="Paste the key here"
        :invalid="!!page.fault"
        :autofocus="solo || reopened"
        :polite="!alone"
        :reveal="alone"
      />
      <p v-if="page.secret?.kind === 'pages'" class="text-xs text-muted">A new key takes effect at the project's next deployment.</p>
      <ul v-if="places.length > unsaved.length">
        <li v-for="p in settled" :key="idOf(p)" class="flex justify-between gap-4 border-t py-3 text-[13px]">
          <span><EnvTag :env="p.env" /> <span class="mt-1 block text-xs text-muted">{{ p.where }}</span></span>
          <span class="flex flex-wrap items-center justify-end gap-x-4 gap-y-1" :class="result(p).tone">
            {{ result(p).text }}
            <Button v-if="failed.includes(idOf(p))" type="button" variant="outline" size="sm" :class="THUMB" class="text-foreground" :aria-label="`Save again to ${spoken(p)}`" @click="page.again(idOf(p))">Save again</Button>
          </span>
        </li>
      </ul>
      <fieldset class="min-w-0">
        <legend class="pb-2 text-[13px] font-semibold">Save it to</legend>
        <label v-for="p in unsaved" :key="p.env" class="flex min-h-[52px] cursor-pointer items-center gap-3 border-t py-2">
          <input type="checkbox" class="size-[18px] shrink-0 cursor-pointer accent-[var(--color-brass)]" :checked="p.ticked" @change="page.tick(p.env, ($event.target as HTMLInputElement).checked)" />
          <span class="min-w-0">
            <EnvTag :env="p.env" />
            <span class="mt-1 block text-xs break-words text-muted">{{ p.where }}</span>
            <span v-if="p.error" class="block text-xs text-balance break-words text-warn">{{ p.error }}</span>
          </span>
        </label>
        <label v-for="w in choices" :key="w.id" class="flex min-h-[52px] items-center gap-3 border-t py-2" :class="w.open && 'cursor-pointer'">
          <input type="checkbox" class="size-[18px] shrink-0 cursor-pointer accent-[var(--color-brass)] disabled:cursor-default disabled:opacity-50" :checked="w.ticked" :disabled="!w.open" @change="page.tickWorker(w.id, ($event.target as HTMLInputElement).checked)" />
          <span class="min-w-0">
            <EnvTag :env="w.env" />
            <span class="mt-1 block text-xs break-words text-muted">{{ w.where }}</span>
          </span>
        </label>
        <template v-if="alone">
          <ElsewhereRow v-for="p in page.elsewhere" :key="`${p.env} ${p.machine} ${p.where_at}`" :place="p" />
        </template>
      </fieldset>
      <p v-if="ticked < unsaved.length + choices.length" class="text-xs text-muted">Places you leave unticked keep the current key.</p>
      <Alert v-if="page.fault" variant="warn" role="alert"><AlertDescription>{{ page.fault }}</AlertDescription></Alert>
      <div class="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" :class="THUMB" class="text-muted" @click="page.fix ? emit('leave') : page.cancel()">{{ page.fix ? 'Later' : 'Cancel' }}</Button>
        <Button type="submit" :class="THUMB" :disabled="!page.value || !ticked"><template v-if="page.fix">Save</template><template v-else>Save to {{ ticked }} {{ ticked === 1 ? 'place' : 'places' }}</template></Button>
      </div>
    </form>

    <template v-else-if="page.phase === 'ended'">
      <p role="alert" tabindex="-1" data-now>{{ page.ended }}</p>
      <div v-if="page.fix" class="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" :class="THUMB" class="text-muted" @click="emit('leave')">Later</Button>
        <Button :class="THUMB" @click="reopen">Paste again</Button>
      </div>
      <Button v-else-if="!page.quiet" :class="THUMB" class="justify-self-end" @click="emit('leave')">Done</Button>
    </template>

    <template v-else>
      <h2 tabindex="-1" data-now class="text-[15px] font-semibold text-balance" :role="page.phase === 'failed' ? 'alert' : undefined">{{ page.phase === 'saving' ? 'Saving' : page.title }}</h2>
      <p v-if="page.ended">{{ page.ended }}</p>
      <ul aria-live="polite">
        <li v-for="p in results" :key="idOf(p)" class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t py-3">
          <span class="min-w-0 flex-1" :class="p.error && 'basis-full sm:basis-0'">
            <EnvTag :env="p.env" />
            <span class="mt-1 block text-xs break-words text-muted">{{ p.where }}</span>
            <span v-if="p.error" class="block text-xs text-balance break-words text-warn">{{ p.error }}</span>
          </span>
          <span class="inline-flex items-center gap-2 text-[13px]" :class="result(p).tone">
            <LoaderCircle v-if="p.status === 'saving'" class="size-[15px] animate-spin motion-reduce:animate-none" aria-hidden="true" />
            <Check v-else-if="p.status === 'saved'" class="size-[15px]" aria-hidden="true" />
            <X v-else-if="p.status === 'failed'" class="size-[15px]" aria-hidden="true" />
            {{ result(p).text }}
          </span>
          <Button v-if="page.phase === 'failed' && failed.length > 1 && failed.includes(idOf(p))" variant="outline" size="sm" :class="THUMB" :aria-label="`Save again to ${spoken(p)}`" @click="page.again(idOf(p))">Save again</Button>
        </li>
      </ul>
      <!-- There before it has words, so that they are read out when they come. -->
      <p role="status" class="empty:-mt-4">{{ page.phase === 'saving' ? '' : page.advice }}</p>
      <template v-if="page.phase === 'failed' || (page.phase === 'done' && !(page.fix && page.quiet))">
        <div class="flex flex-wrap justify-end gap-2">
          <template v-if="page.fix && page.phase === 'done' && !page.settled">
            <Button variant="ghost" :class="THUMB" class="text-muted" @click="emit('leave')">Later</Button>
            <Button :class="THUMB" @click="reopen">Paste again</Button>
          </template>
          <template v-else-if="page.phase === 'done'">
            <Button v-if="page.provider.page" as="a" :href="page.provider.page" target="_blank" rel="noopener noreferrer" variant="outline" :class="THUMB">
              Open {{ page.provider.name }} keys <ExternalLink />
            </Button>
            <Button :class="THUMB" @click="emit('leave')">Done</Button>
          </template>
          <template v-else>
            <Button variant="ghost" :class="THUMB" class="text-muted" @click="emit('leave')">{{ page.fix ? 'Later' : 'Dismiss' }}</Button>
            <Button v-if="page.fix && (page.refusedToo || (page.ended && (alone || page.refusal)))" variant="outline" :class="THUMB" @click="reopen">Paste again</Button>
            <Button v-if="failed.length === 1" :class="THUMB" @click="page.again(failed[0]!)">Save again</Button>
          </template>
        </div>
      </template>
    </template>
  </div>
</template>
