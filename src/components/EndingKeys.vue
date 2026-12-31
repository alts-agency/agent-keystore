<script setup lang="ts">
import { computed, nextTick, useTemplateRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import type { ConsoleKey } from '@/lib/console-types'
import { endingHeading, endingShown, FIRST, isEcho, type EndingRow } from '@/lib/ending'
import { state } from '@/lib/store'

// The keys that end within 30 days or have ended, each with Replace. Where the focus goes when a row leaves is Home's.
const props = defineProps<{ rows: EndingRow[] }>()
const emit = defineEmits<{ (event: 'open' | 'replace', key: ConsoleKey): void }>()
const THUMB = 'max-md:min-h-11'

const shown = computed(() => endingShown(props.rows, state.endingAll))
const more = computed(() => props.rows.length > shown.value.length)

const root = useTemplateRef<HTMLElement>('root')
/** Caught before any button of the box hears it. */
function dropEcho(event: MouseEvent | KeyboardEvent) {
  if (!isEcho(event)) return
  event.preventDefault()
  event.stopPropagation()
}
async function showAll() {
  state.endingAll = true
  await nextTick()
  root.value?.querySelectorAll<HTMLElement>('[data-ending]')[FIRST]?.querySelector('button')?.focus()
}
// The button also goes when a read leaves no more than five keys: the focus it held goes to the last of them.
watch(more, async () => {
  if (!document.activeElement?.matches('[data-ending-all]')) return
  await nextTick()
  if (document.activeElement === document.body) root.value?.querySelector<HTMLElement>('[data-ending]:last-child button')?.focus({ preventScroll: true })
})
</script>

<template>
  <section ref="root" class="mb-6 rounded-lg border bg-card px-4 py-[18px] md:px-6 md:py-[22px]" aria-labelledby="ending-keys" @click.capture="dropEcho" @keydown.capture="dropEcho">
    <h2 id="ending-keys" class="mb-1.5 text-[15px] font-semibold">{{ endingHeading(rows) }}</h2>
    <ul>
      <li v-for="row in shown" :key="row.key.id" :data-ending="row.key.id" class="flex items-center justify-between gap-x-6 gap-y-3 border-t py-3 first:border-t-0 max-md:flex-wrap">
        <div class="min-w-0">
          <button
            type="button"
            class="block max-w-full scroll-mt-24 scroll-mb-16 cursor-pointer rounded-sm text-left font-medium break-words hover:underline max-md:min-h-11"
            @click="emit('open', row.key)"
          >{{ row.what }}</button>
          <p class="text-[13px] break-words text-muted">{{ row.project }}</p>
          <p class="text-[13px] text-warn">{{ row.ends }}</p>
        </div>
        <Button v-if="row.replace" type="button" variant="outline" class="flex-none" :class="THUMB" :aria-label="`Replace ${row.named}`" @click="emit('replace', row.key)">Replace</Button>
      </li>
    </ul>
    <Button v-if="more" type="button" variant="outline" data-ending-all class="mt-1.5" :class="THUMB" @click="showAll">Show all {{ rows.length }}</Button>
  </section>
</template>
