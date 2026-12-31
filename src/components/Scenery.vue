<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'

// The background: one ASCII scene, a different one at random on each load (src/scenes). The scrim keeps the console's
// text readable over the brighter scenes; the scene itself pauses off screen and under reduced motion.
// The scenes are their own chunk, fetched once the first view is drawn: `ready` says when that is.
const props = withDefaults(defineProps<{ ready?: boolean }>(), { ready: true })
const host = ref<HTMLDivElement | null>(null)
let stop: (() => void) | null = null
let gone = false

async function start(): Promise<void> {
  // The scene is decoration: offline, or its file gone after a deploy, leaves the plain ground.
  const scenes = await import('@/scenes').catch(() => null)
  if (scenes && !gone && host.value) stop = scenes.startScene(host.value)
}

// After the DOM holds the view (post), then one frame and one task, so it is painted before the scene is fetched.
const unwatch = watch(
  [() => props.ready, host],
  ([ready, el]) => {
    if (!ready || !el) return
    unwatch()
    requestAnimationFrame(() => setTimeout(() => void start()))
  },
  { flush: 'post' },
)
onBeforeUnmount(() => {
  gone = true
  stop?.()
})
</script>

<template>
  <div ref="host" class="scenery" aria-hidden="true">
    <div class="scrim" />
  </div>
</template>

<style scoped>
.scenery {
  position: fixed;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  background: var(--color-canvas);
  pointer-events: none;
}
.scrim {
  position: absolute;
  inset: 0;
  z-index: 1;
  background: color-mix(in oklab, var(--color-canvas) 74%, transparent);
}
</style>
