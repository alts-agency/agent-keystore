<script setup lang="ts">
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { computed, ref, watch } from 'vue'
import { Check, Copy, TriangleAlert } from 'lucide-vue-next'
import type { ApiTokenMinted } from '../../shared/types'
import { mintToken, state } from '@/lib/store'
import { workerProjects } from '@/lib/keys'
import UiSheet from './UiSheet.vue'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ (event: 'close'): void }>()

const name = ref('')
const appId = ref('any')
const apps = computed(() => workerProjects(state.data?.apps ?? []))
const forOne = computed(() => apps.value.find((app) => app.id === appId.value)?.name)
const busy = ref(false)
const minted = ref<ApiTokenMinted | null>(null)
const copied = ref(false)

watch(
  () => props.open,
  (open) => {
    if (!open) return
    name.value = ''
    appId.value = 'any'
    busy.value = false
    minted.value = null
    copied.value = false
  },
)

async function submit(): Promise<void> {
  if (!name.value.trim() || busy.value) return
  busy.value = true
  minted.value = await mintToken(name.value.trim(), appId.value === 'any' ? null : appId.value)
  busy.value = false
}

async function copy(): Promise<void> {
  if (!minted.value) return
  try {
    await navigator.clipboard.writeText(minted.value.token)
    copied.value = true
  } catch {
    copied.value = false
  }
}
</script>

<template>
  <UiSheet :open="open" title="Create a token" @close="emit('close')">
    <div v-if="!minted" class="space-y-5">
      <label class="block">
        <span class="mb-1.5 block text-xs font-medium text-muted">What it is for</span>
        <Input
          v-model="name"
          placeholder="the ask window on this laptop"
          autocomplete="off"
          @keydown.enter.prevent="submit"
        />
      </label>
      <label class="block">
        <span class="mb-1.5 block text-xs font-medium text-muted">Which projects</span>
        <Select v-model="appId">
          <SelectTrigger class="w-full"><SelectValue placeholder="Choose" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="any">For every project</SelectItem>
            <SelectItem v-for="app in apps" :key="app.id" :value="app.id">Only for {{ app.name }}</SelectItem>
          </SelectContent>
        </Select>
        <span class="mt-1.5 block text-xs text-faint">
          {{ forOne
            ? `It lets the Worker of ${forOne} test its own keys and report whether they work.`
            : 'A token lets an agent ask for, add and replace keys. It cannot read a key or delete one.' }}
        </span>
      </label>
    </div>

    <div v-else class="space-y-5">
      <Alert>
        <TriangleAlert class="text-primary" />
        <AlertDescription>Copy the token now. It is shown only once.</AlertDescription>
      </Alert>

      <div class="rounded-xl border p-4 border-border" style="background: #0a0d0f">
        <p class="text-xs text-faint">Token</p>
        <p class="mono mt-2 text-xs break-all text-text">{{ minted.token }}</p>
        <Button variant="outline" size="sm" type="button" class="mt-3" @click="copy">
          <Check v-if="copied" class="text-ok" />
          <Copy v-else />
          {{ copied ? 'Copied' : 'Copy' }}
        </Button>
      </div>

      <p class="mono text-xs break-words text-faint">
        {{ minted.record.prefix }}… · {{ minted.record.name }} ·
        {{ minted.record.appName ? 'Only for ' + minted.record.appName : 'For every project' }}
      </p>
    </div>

    <template #footer>
      <div class="flex items-center justify-end gap-2">
        <Button variant="ghost" v-if="!minted" type="button" @click="emit('close')">Cancel</Button>
        <Button v-if="!minted" type="button" :disabled="!name.trim() || busy" @click="submit">
          {{ busy ? 'Creating…' : 'Create a token' }}
        </Button>
        <Button v-else type="button" @click="emit('close')">Done</Button>
      </div>
    </template>
  </UiSheet>
</template>