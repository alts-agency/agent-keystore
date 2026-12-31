<script setup lang="ts">
import { computed, onUpdated, useTemplateRef } from 'vue'
import { useEventListener } from '@vueuse/core'
import { state } from '@/lib/store'
import type { ConsoleKey } from '@/lib/console-types'
import { matches, squareWords, STATE_WORD, stateCounts, type HomePanel, type SquareState } from '@/lib/home'
import { view } from '@/lib/inview'
import { squareInWords, tipAt } from '@/lib/tip'

// Every key as a small square under its project: the colour says whether it works, the icons where it is, and a plain one is a file
// on the desktop. The three numbers are buttons that dim what does not match; a dimmed square can still be reached and opened. The
// places beside them only explain the icons. What a square is stands beside it while it is pointed at or has the focus.
const props = defineProps<{ panel: HomePanel }>()
const emit = defineEmits<{ (event: 'open', key: ConsoleKey): void }>()

const counts = computed(() => stateCounts(props.panel))
const press = (one: SquareState) => (state.panelState = state.panelState === one ? null : one)

const COLOUR: Record<SquareState, string> = {
  works: 'bg-[color-mix(in_oklab,var(--color-ok)_78%,var(--color-canvas))]',
  untested: 'bg-[color-mix(in_oklab,var(--color-faint)_88%,var(--color-surface))]',
  refused: 'bg-bad',
}

// ---- the words of a square ----
const root = useTemplateRef<HTMLElement>('root')
const tip = useTemplateRef<HTMLElement>('tip')
const words = squareInWords()
const shown = computed(() => {
  const id = words.shown.value
  return id ? props.panel.squares.find((one) => one.key.id === id) : undefined
})
const squareAt = (event: Event) => (event.target as Element).closest<HTMLElement>('[data-key]')
const idAt = (event: Event) => squareAt(event)?.dataset.key ?? null

/** Again on a scroll: Tab brings a square into view after it has the focus. */
function place(): void {
  const at = shown.value && root.value?.querySelector(`[data-key="${shown.value.key.id}"]`)?.getBoundingClientRect()
  if (!at || !tip.value) return
  const panel = root.value!.getBoundingClientRect()
  const { style } = tip.value
  style.maxHeight = ''
  const { left, top, room } = tipAt(at, { width: tip.value.offsetWidth, height: tip.value.offsetHeight }, panel, view())
  // From inside the panel's border.
  style.left = `${left - panel.left - root.value!.clientLeft}px`
  style.top = `${top - panel.top - root.value!.clientTop}px`
  style.maxHeight = `${room}px`
}
onUpdated(place)
useEventListener(window, 'resize', place)
useEventListener(window, 'scroll', place, { capture: true, passive: true })
</script>

<template>
  <section ref="root" class="relative mt-5 rounded-lg border bg-card px-4 py-[18px] md:px-6 md:py-[22px]" aria-label="Every key">
    <div class="flex flex-wrap items-center justify-between gap-x-6 gap-y-4 border-b pb-[22px]">
      <div class="-ml-2 flex gap-0.5 md:-ml-3 md:gap-2" role="group" aria-label="The last test">
        <button
          v-for="one in counts"
          :key="one.state"
          type="button"
          class="min-h-11 cursor-pointer rounded-md border p-2 text-left hover:bg-secondary md:px-3"
          :class="state.panelState === one.state ? 'border-line-strong bg-secondary' : 'border-transparent'"
          :aria-pressed="state.panelState === one.state"
          @click="press(one.state)"
        >
          <span class="block text-[28px] leading-[1.1] font-semibold tracking-[-0.02em] tabular-nums md:text-[34px]">{{ one.keys }}</span>
          {{ ' ' }}
          <span class="mt-1 flex items-center gap-2 text-[13px] whitespace-nowrap text-muted"><i class="size-2.5 rounded-[3px]" :class="COLOUR[one.state]" aria-hidden="true" />{{ STATE_WORD[one.state] }}</span>
        </button>
      </div>
      <ul v-if="panel.legend.length" class="flex flex-wrap gap-x-[22px] gap-y-2 text-[13px] text-muted" aria-label="Where the keys are">
        <li v-for="one in panel.legend" :key="one.label" class="inline-flex items-center gap-2">
          <component :is="one.icon" v-if="one.icon" class="size-[18px] text-foreground" :stroke-width="2.25" aria-hidden="true" />
          <i v-else class="size-[18px] rounded-sm" :class="COLOUR.untested" aria-hidden="true" />
          <span>{{ one.label }} <b class="font-semibold text-foreground tabular-nums">{{ one.keys }}</b></span>
        </li>
      </ul>
    </div>

    <div
      class="columns-[2_130px] gap-4 pt-[22px] md:columns-[4_200px] md:gap-7"
      @mouseover="words.over(idAt($event))"
      @mousemove="words.moved"
      @mouseleave="words.over(null)"
      @focusin="words.focus(squareAt($event)?.matches(':focus-visible') ? idAt($event) : null)"
      @focusout="words.focus(null)"
    >
      <section v-for="p in panel.projects" :key="p.id" class="break-inside-avoid pb-5" :aria-label="p.name">
        <h2 class="mb-2 text-[13px] font-medium break-words text-muted">{{ p.name }}</h2>
        <ul class="flex flex-wrap gap-1.5">
          <li v-for="one in p.squares" :key="one.key.id" class="flex">
            <!-- What can be pressed reaches half the gap. The colour and the icons are inside, so that a dimmed square keeps its focus ring. -->
            <button
              type="button"
              :data-key="one.key.id"
              :aria-label="`${one.what}, ${squareWords(one)}`"
              class="group relative h-7 min-w-7 scroll-mt-24 cursor-pointer rounded-sm after:absolute after:-inset-[3px]"
              @click="emit('open', one.key)"
            >
              <span
                class="flex size-full items-center justify-center gap-[5px] rounded-sm px-1.5 text-canvas transition-[opacity,scale] duration-150 group-hover:scale-115 motion-reduce:transition-none"
                :class="[
                  COLOUR[one.state],
                  one.state === 'refused' && 'outline-2 outline-offset-1 outline-bad group-focus-visible:outline-none',
                  !matches(one, state.panelState) && 'opacity-[0.16]',
                ]"
              >
                <component :is="icon" v-for="(icon, i) in one.icons" :key="i" class="size-4 shrink-0" :stroke-width="2.25" aria-hidden="true" />
              </span>
            </button>
          </li>
        </ul>
      </section>
    </div>

    <!-- A square's name already says it to a screen reader. -->
    <p v-if="shown" ref="tip" aria-hidden="true" class="pointer-events-none absolute top-0 left-0 z-10 flex w-max flex-col max-w-[min(320px,100%)] rounded-md border border-line-strong bg-secondary px-3 py-2 text-[13px]">
      <span class="min-h-0 overflow-hidden font-medium break-words">{{ shown.what }}</span>
      <span class="shrink-0" :class="shown.state === 'refused' ? 'text-bad' : 'text-muted'">{{ squareWords(shown) }}</span>
    </p>
  </section>
</template>
