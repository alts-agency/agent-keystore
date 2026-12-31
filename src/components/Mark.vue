<script setup lang="ts">
// The Alts chevron, in brass. A keyhole sits in its open side wherever the badge is drawn large enough to carry one:
// below that it would be a smudge, so the chevron stands alone and still belongs to the same family.
import { computed } from 'vue'

const props = withDefaults(defineProps<{ size?: number; detail?: boolean }>(), {
  size: 32,
  detail: undefined,
})

const keyhole = computed(() => props.detail ?? props.size >= 64)
</script>

<template>
  <svg :width="size" :height="size" viewBox="0 0 256 256" role="img" aria-label="Keystore" class="shrink-0">
    <rect width="256" height="256" rx="58" fill="#0b0d0f" />
    <polyline
      points="74,56 154,128 74,200"
      fill="none"
      stroke="#d9a94e"
      stroke-width="30"
      stroke-linecap="butt"
      stroke-linejoin="miter"
    />
    <g v-if="keyhole" fill="#ffffff">
      <circle cx="196" cy="116" r="24" />
      <rect x="186.5" y="128" width="19" height="35" rx="6" />
    </g>
  </svg>
</template>
