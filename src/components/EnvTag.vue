<script setup lang="ts">
import { envName } from '../../shared/types'

// An environment as the console writes it everywhere: its word in one grey tag, the same weight for each.
defineProps<{ env: string }>()
</script>

<template>
  <span class="inline-block rounded-md border px-2 py-0.5 text-xs text-muted">{{ envName(env) }}</span>
</template>
