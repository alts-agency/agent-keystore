<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { ArrowLeft } from 'lucide-vue-next'
import { requests } from '@/lib/requests'
import { createReplacePage, waiting } from '@/lib/waiting'
import { closeReplace, guard, state } from '@/lib/store'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import RequestCard from '@/components/RequestCard.vue'

// Replacing one key: the card a refused key has on Home, for any key and at the full width. The box is there from the start, and
// nothing is written before Save. With an agent's open ask for the key it is that ask's own card.
const { own: page, mine, card, over, back, done, dirty, drop } = createReplacePage(state.keyId!)
const THUMB = 'max-md:min-h-11'
/** The one card: an agent's when one is open, else his own. */
const shown = computed(() => card.value ?? mine.value)

const heading = useTemplateRef<HTMLHeadingElement>('heading')
const root = useTemplateRef<HTMLDivElement>('root')
// The key was deleted while he was on its card, which took the focus with it.
watch(heading, (now) => now && document.activeElement === document.body && now.focus({ preventScroll: true }), { flush: 'post' })
const unload = (event: BeforeUnloadEvent) => {
  if (dirty()) event.preventDefault()
}
/** The asks could not be read. Until they are, nobody knows what stands here, so there is no box yet. */
const unread = ref(false)

// ---- the ask's card is finished with ----
let left = false
/** The browser goes back a moment later: until then the card stands as it is, and only then is it put away. A paste of his own that waited comes first. */
function finished() {
  if (left) return
  // The box takes the focus from here; a save that failed has none.
  if (back()) return void nextTick(() => root.value?.querySelector<HTMLElement>('[data-now]')?.focus({ preventScroll: true }))
  left = true
  guard.ask = null
  closeReplace()
}
watch(over, (now) => now && finished())
/** Done or Later on his own replace. */
function leaveOwn() {
  done()
  closeReplace()
}

onMounted(() => {
  heading.value?.focus({ preventScroll: true })
  guard.ask = () => {
    if (!dirty()) return true
    if (!window.confirm('Leave this page? What you pasted will be dropped.')) return false
    drop()
    return true
  }
  window.addEventListener('beforeunload', unload)
  void page.load().finally(() => (unread.value = !page.decided))
})
onBeforeUnmount(() => {
  guard.ask = null
  window.removeEventListener('beforeunload', unload)
  page.leave()
  if (left && card.value && !over.value) void waiting.dismiss(card.value)
})
</script>

<template>
  <div ref="root" class="flex flex-col gap-4">
    <template v-if="shown">
      <div class="-mx-3 -my-2 flex flex-col gap-2 rounded-lg bg-background/85 px-3 py-2">
        <a :href="`/keys/${state.keyId}`" :class="THUMB" class="inline-flex min-h-8 min-w-11 items-center gap-2 self-start text-[13px] text-muted hover:text-foreground" @click.exact.prevent="closeReplace">
          <ArrowLeft class="size-[15px] shrink-0" aria-hidden="true" />Back to the key
        </a>
      </div>
      <RequestCard :key="shown.id" :card="shown" :now="requests.serverNow.value" solo alone @open="closeReplace" @leave="card ? finished() : leaveOwn()">
        <template v-if="!card && !page.decided" #box>
          <Alert v-if="unread" variant="warn" role="alert"><AlertDescription>Keystore could not be reached. The box comes when it answers.</AlertDescription></Alert>
          <Skeleton v-else class="h-48 w-full" />
        </template>
      </RequestCard>
    </template>

    <div v-else class="rounded-lg border bg-card px-4 py-8 text-center">
      <h1 ref="heading" tabindex="-1" class="outline-none">This key is not in Keystore any more.</h1>
      <Button variant="outline" :class="THUMB" class="mt-4" @click="closeReplace">Back</Button>
    </div>
  </div>
</template>
