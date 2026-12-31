<script setup lang="ts">
import { changeThere, placesOf } from '@/lib/keys'
import type { Replace } from '@/lib/replace'
import EnvTag from '@/components/EnvTag.vue'

// A place no save reaches, on the key's replace page: where it is and where he changes it himself.
defineProps<{ place: Replace['elsewhere'][number] }>()
</script>

<template>
  <div class="flex min-h-[52px] items-center gap-3 border-t py-2">
    <!-- In the tick's column, one under the other for a file on both machines, so that the words stand under those above. -->
    <span class="flex w-[18px] shrink-0 flex-col gap-1 text-muted" aria-hidden="true"><component :is="kept.icon" v-for="kept in placesOf(place)" :key="kept.id" class="size-[18px]" /></span>
    <span class="min-w-0">
      <EnvTag :env="place.env" />
      <span class="mt-1 block text-xs break-words text-warn">{{ changeThere(place) }}</span>
    </span>
  </div>
</template>
