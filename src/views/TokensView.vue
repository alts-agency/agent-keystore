<script setup lang="ts">
import { computed, nextTick, reactive, ref, useTemplateRef, watch } from 'vue'
import { KeySquare, Plus } from 'lucide-vue-next'
import { state, revokeToken } from '@/lib/store'
import { relative, fullDate } from '@/lib/format'
import TokenSheet from '@/components/TokenSheet.vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

// Turn off has no way back, so it takes two presses, as Delete does in Home's box of unused keys.
const THUMB = 'max-md:min-h-11'
// Under lg the columns stand closer, a date takes two lines at most, and a long name wraps.
const CLOSE = 'md:max-lg:px-1'
const LAST_USED = `${CLOSE} md:max-lg:min-w-[78px] md:max-lg:whitespace-normal`
const CREATED = `${CLOSE} md:max-lg:min-w-[94px] md:max-lg:whitespace-normal`
// Beside the columns there is room for the question only from xl. Between md and xl it has a line of its own under its row,
// so that no column goes and no name is cut.
const ASKS_ROW = 'md:max-xl:relative md:max-xl:*:pt-3.5 md:max-xl:*:pb-14'
const ASKS = 'inline-flex justify-end gap-2 max-md:flex-col-reverse md:max-xl:absolute md:max-xl:right-4 md:max-xl:bottom-3'

const sheet = ref(false)
/** Those that are off last, also before the next read. */
const tokens = computed(() => [...(state.data?.tokens ?? [])].sort((a, b) => Number(!!a.revokedAt) - Number(!!b.revokedAt)))
const live = computed(() => tokens.value.filter((token) => !token.revokedAt).map((token) => token.id))

const root = useTemplateRef<HTMLElement>('root')
/** The row that asks once more, and those whose call runs. */
const asking = ref<string | null>(null)
const running = reactive(new Set<string>())
const asks = (id: string) => asking.value === id || running.has(id)

/** The focus goes to what a row can do now (Turn off, Keep it), else to the page's heading. */
async function toNow(id: string | undefined): Promise<void> {
  await nextTick()
  if (!root.value) return
  const button = root.value.querySelector<HTMLElement>(`[data-token="${id}"] [data-now]`)
  ;(button ?? document.querySelector<HTMLElement>('h1'))?.focus()
}
/** The live token after one that went off, else the last one. */
const after = (before: string[], id: string) => before.slice(before.indexOf(id) + 1).find((one) => live.value.includes(one)) ?? live.value.at(-1)

function ask(id: string): void {
  asking.value = id
  void toNow(id)
}
function keep(): void {
  const id = asking.value
  if (!id || running.has(id)) return
  asking.value = null
  void toNow(id)
}
/** The second click of a double click on Turn off lands here, and is not his second press: the focus goes back to Keep it. */
async function forGood(event: MouseEvent, id: string): Promise<void> {
  if (event.detail > 1) return toNow(id)
  if (running.has(id)) return
  const before = live.value
  running.add(id)
  const off = await revokeToken(id)
  running.delete(id)
  if (asking.value === id) asking.value = null
  // Focus that he took elsewhere meanwhile stays there.
  const at = document.activeElement
  if (!at || at === document.body || at.closest<HTMLElement>('[data-token]')?.dataset.token === id) void toNow(off ? after(before, id) : id)
}
// A read that comes by itself can turn off or move the row that holds the focus.
watch(live, async (now, before) => {
  const id = document.activeElement?.closest<HTMLElement>('[data-token]')?.dataset.token
  if (asking.value && !now.includes(asking.value)) asking.value = null
  await nextTick()
  if (id && !running.has(id) && document.activeElement === document.body) void toNow(now.includes(id) ? id : after(before, id))
})
</script>

<template>
  <div ref="root" class="flex flex-col gap-6" @keydown.esc="keep">
    <div class="-mx-3 -my-2 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-lg bg-background/85 px-3 py-2">
      <p class="min-w-0 flex-1 basis-[280px] text-muted">An agent uses a token to ask for, add and replace keys. It cannot read a key or delete one.</p>
      <Button :class="THUMB" @click="sheet = true"><Plus />Create a token</Button>
    </div>

    <Card class="gap-0 overflow-hidden py-0">
      <Table v-if="tokens.length">
        <TableHeader>
          <TableRow class="hover:bg-transparent">
            <TableHead class="h-10 px-4 text-xs text-faint">Token</TableHead>
            <TableHead class="hidden h-10 text-xs text-faint md:table-cell" :class="CLOSE">Starts with</TableHead>
            <TableHead class="hidden h-10 text-xs text-faint md:table-cell" :class="LAST_USED">Last used</TableHead>
            <TableHead class="hidden h-10 text-xs text-faint md:table-cell" :class="CREATED">Created</TableHead>
            <TableHead class="h-10 w-24 pr-4"><span class="sr-only">Actions</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="token in tokens" :key="token.id" :data-token="token.id" :class="!token.revokedAt && asks(token.id) ? ASKS_ROW : ''">
            <TableCell class="w-full max-w-0 px-4 py-3.5 md:w-2/5">
              <p class="truncate text-sm md:max-lg:break-words md:max-lg:whitespace-normal" :class="token.revokedAt ? 'text-faint' : 'text-text'">{{ token.name }}</p>
              <p class="mt-0.5 text-xs whitespace-normal text-faint">
                <template v-if="token.revokedAt">Turned off on {{ fullDate(token.revokedAt) }} · </template>{{ token.appName ? 'Only for ' + token.appName : 'For every project' }}
              </p>
            </TableCell>
            <TableCell class="mono hidden truncate text-xs md:table-cell" :class="[CLOSE, token.revokedAt ? 'text-faint' : 'text-muted']">{{ token.prefix }}…</TableCell>
            <TableCell class="hidden text-xs text-faint md:table-cell" :class="LAST_USED">{{ relative(token.lastUsedAt) }}</TableCell>
            <TableCell class="hidden text-xs text-faint md:table-cell" :class="CREATED">{{ fullDate(token.createdAt) }}</TableCell>
            <!-- The second press of a double click can fall beside the question: it does not take the focus from Keep it. -->
            <TableCell class="pr-4 text-right md:max-lg:pl-0" @mousedown="$event.detail > 1 && $event.preventDefault()">
              <span v-if="token.revokedAt" class="text-xs text-faint">—</span>
              <span v-else-if="asks(token.id)" :class="ASKS">
                <Button type="button" variant="ghost" size="sm" data-now :class="THUMB" :aria-label="`Keep it: ${token.name}`" :disabled="running.has(token.id)" @click="keep">Keep it</Button>
                <Button type="button" variant="outline" size="sm" :class="THUMB" :aria-label="`Turn off for good: ${token.name}`" :disabled="running.has(token.id)" @click="forGood($event, token.id)">Turn off for good</Button>
              </span>
              <Button v-else type="button" variant="ghost" size="sm" data-now :class="THUMB" :aria-label="`Turn off ${token.name}`" @click="ask(token.id)">Turn off</Button>
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>

      <div v-else class="flex flex-col items-center px-6 py-16 text-center">
        <KeySquare class="size-[26px] text-faint" aria-hidden="true" />
        <p class="mt-4 text-[14px] font-medium">No agent has a token yet</p>
      </div>
    </Card>

    <TokenSheet :open="sheet" @close="sheet = false" />
  </div>
</template>
