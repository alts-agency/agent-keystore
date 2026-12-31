<script setup lang="ts">
import { nextTick, onBeforeUnmount, useTemplateRef, watch } from 'vue'
import { LoaderCircle } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import type { ConsoleKey } from '@/lib/console-types'
import { unused, unusedHeading, type UnusedRow } from '@/lib/unused'

// The keys whose description says nothing uses them, each with Delete: two presses, no typing. Where the focus goes when a
// row leaves is Home's.
const props = defineProps<{ rows: UnusedRow[] }>()
const emit = defineEmits<{ (event: 'open', key: ConsoleKey): void }>()
const THUMB = 'max-md:min-h-11'

const root = useTemplateRef<HTMLElement>('root')
/** What a row can do now: Delete, Keep, or the word that it runs. */
const toNow = (id: string) => root.value?.querySelector<HTMLElement>(`[data-unused="${id}"] [data-now]`)?.focus()
async function press(id: string, act: () => unknown) {
  void act()
  await nextTick()
  toNow(id)
}
/** The second click of a double click on Delete lands here, and is not his second press. */
function forGood(event: MouseEvent, row: UnusedRow) {
  if (event.detail < 2) void press(row.key.id, () => unused.remove(row))
}
function escape() {
  const row = props.rows.find((one) => unused.phase(one.key.id) === 'open')
  if (row) void press(row.key.id, unused.shut)
}
// A delete that fails, or a row that moves, takes the focus from under him: it stays in that row.
watch(() => props.rows.map(({ key }) => `${key.id} ${unused.phase(key.id)}`).join(), async () => {
  const id = document.activeElement?.closest<HTMLElement>('[data-unused]')?.dataset.unused
  // An open row that left does not come back open.
  if (!props.rows.some(({ key }) => unused.phase(key.id) === 'open')) unused.shut()
  await nextTick()
  if (id && document.activeElement === document.body) toNow(id)
})
onBeforeUnmount(unused.shut)
</script>

<template>
  <section ref="root" class="mt-5 rounded-lg border bg-card px-4 py-[18px] md:px-6 md:py-[22px]" aria-labelledby="unused-keys" @keydown.esc="escape">
    <h2 id="unused-keys" class="mb-1.5 text-[15px] font-semibold">{{ unusedHeading(rows.length) }}</h2>
    <ul>
      <li v-for="row in rows" :key="row.key.id" :data-unused="row.key.id" class="flex items-center justify-between gap-x-6 gap-y-3 border-t py-3 first:border-t-0 max-md:flex-wrap">
        <div class="min-w-0">
          <button
            type="button"
            class="block max-w-full scroll-mt-24 scroll-mb-16 cursor-pointer rounded-sm text-left font-medium break-words hover:underline disabled:cursor-default disabled:no-underline max-md:min-h-11"
            :disabled="unused.phase(row.key.id) === 'runs'"
            @click="emit('open', row.key)"
          >{{ row.what }}</button>
          <p class="text-[13px] break-words text-muted">{{ row.under }}</p>
          <p v-if="row.kept" class="text-[13px] break-words">{{ row.kept }}</p>
          <p v-if="unused.fault(row.key.id)" role="alert" class="mt-1 text-[13px] text-balance break-words text-warn">{{ unused.fault(row.key.id) }}</p>
        </div>
        <p v-if="unused.phase(row.key.id) === 'runs'" tabindex="-1" data-now role="status" class="flex min-h-9 flex-none items-center gap-2 text-muted max-md:min-h-11">
          <LoaderCircle class="size-[15px] animate-spin motion-reduce:animate-none" aria-hidden="true" />Deleting
        </p>
        <div v-else-if="unused.phase(row.key.id) === 'open'" class="flex flex-none gap-2">
          <Button type="button" variant="ghost" data-now :class="THUMB" :aria-label="`Keep ${row.named}`" @click="press(row.key.id, unused.shut)">Keep</Button>
          <Button type="button" variant="outline" :class="THUMB" :aria-label="`Delete for good: ${row.named}`" @click="forGood($event, row)">Delete for good</Button>
        </div>
        <Button v-else type="button" variant="outline" data-now class="flex-none" :class="THUMB" :aria-label="`Delete ${row.named}`" @click="press(row.key.id, () => unused.open(row.key.id))">Delete</Button>
      </li>
    </ul>
  </section>
</template>
