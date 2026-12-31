import { nextTick, onMounted, watch, type Ref } from 'vue'
import { inView } from './inview'

/**
 * What held the focus is often gone when a step changes (Save, Cancel): the focus then goes to what is shown now
 * (`data-now`), else to the heading above it (`data-head`). Focus that was elsewhere is left alone.
 */
export function useKeepFocus(root: Readonly<Ref<HTMLElement | null>>, step: () => string): void {
  watch(step, async () => {
    // Asked before the page redraws, while the pressed button is still there.
    if (!root.value?.contains(document.activeElement)) return
    await nextTick()
    const at = root.value?.querySelector<HTMLElement>('[data-now]') ?? root.value?.querySelector<HTMLElement>('[data-head]')
    at?.focus({ preventScroll: true })
  })
}

let opening = false
/** Called as Home is set up: until its boxes have looked, the menu entry that opened it counts as nothing. */
export function homeOpens(): void {
  opening = true
  onMounted(() => void nextTick(() => (opening = false)))
}

/**
 * Whether a card's box may take the focus: only from nothing (the page or its heading) or from its own card, and only when
 * it is on screen. An ask comes by itself: what he types elsewhere, or presses to scroll a list, must not land in it.
 */
export function focusIsFree(box: HTMLElement): boolean {
  if (!inView(box)) return false
  const at = document.activeElement
  if (!at || at === document.body || at.matches('h1')) return true
  return !!box.closest('article')?.contains(at) || (opening && at.matches('nav [data-view=home]'))
}
