import { computed, ref } from 'vue'

// The words beside a square of Home's panel: which square they are for, and where they stand.

/**
 * The square reached last has the words, by Tab or by a mouse that moved. A page that scrolls or opens under a mouse at rest
 * also says it is over a square: that alone takes nothing from the focus.
 */
export function squareInWords() {
  const pointed = ref<string | null>(null)
  const focused = ref<string | null>(null)
  const byMouse = ref(false)
  return {
    shown: computed(() => (byMouse.value ? (pointed.value ?? focused.value) : (focused.value ?? pointed.value))),
    over: (id: string | null) => void (pointed.value = id),
    moved: () => void (byMouse.value = true),
    focus(id: string | null): void {
      focused.value = id
      if (id) byMouse.value = false
    },
  }
}

type Box = { left: number; right: number; top: number; bottom: number }
const GAP = 8

/**
 * Above the square, else under it, else on the side with more room and as near as the view lets it. `room` is what the view
 * can hold at most. The panel's sides are in the window. A square out of view keeps its words with it.
 */
export function tipAt(square: Box, tip: { width: number; height: number }, panel: Box, view: { top: number; bottom: number }): { left: number; top: number; room: number } {
  const room = Math.max(0, view.bottom - view.top)
  const height = Math.min(tip.height, room)
  const left = Math.max(panel.left, Math.min(panel.right - tip.width, (square.left + square.right - tip.width) / 2))
  const above = square.top - GAP - height
  const under = square.bottom + GAP
  const fits = (top: number) => top >= view.top && top + height <= view.bottom
  const top = fits(above) || square.bottom <= view.top || square.top >= view.bottom ? above
    : fits(under) ? under
    : square.top - view.top > view.bottom - square.bottom ? view.top : view.bottom - height
  return { left, top, room }
}
