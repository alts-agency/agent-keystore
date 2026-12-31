<script setup lang="ts">
import { ref } from 'vue'
import { Button } from '@/components/ui/button'
import { GIVE } from '@/lib/empty'

// The first Home of a computer's own Keystore: the one text that a new user gives to an agent.
const said = ref<'copied' | 'refused' | null>(null)

async function copy(): Promise<void> {
  try {
    await navigator.clipboard.writeText(GIVE)
    said.value = 'copied'
  } catch {
    said.value = 'refused'
  }
}
</script>

<template>
  <section class="grid gap-4 rounded-lg border bg-card p-5 text-sm" aria-labelledby="give">
    <h2 id="give" class="text-[15px] font-semibold">Give this to your agent</h2>
    <p class="rounded-md border border-input bg-[#0a0d0f] p-4 break-words select-all">{{ GIVE }}</p>
    <div class="flex flex-wrap items-center justify-end gap-x-4 gap-y-2">
      <p v-if="said === 'refused'" class="text-warn" role="status">The browser did not copy it. Select the text and copy it yourself.</p>
      <Button type="button" class="max-md:min-h-11" @click="copy">{{ said === 'copied' ? 'Copied' : 'Copy' }}</Button>
    </div>
  </section>
</template>
