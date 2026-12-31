<script setup lang="ts">
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { computed, ref, watch } from 'vue'
import { Copy } from 'lucide-vue-next'
import type { ApiApp, ApiSecret } from '../../shared/types'
import { ENV_LABEL } from '../../shared/types'
import { copySecret } from '@/lib/store'
import { useTurn } from '@/lib/turn'
import { savedEnvs, storeNames } from '@/lib/keypage'
import UiSheet from './UiSheet.vue'

const props = defineProps<{ open: boolean; secret: ApiSecret | null; apps: ApiApp[]; gone?: boolean }>()
const emit = defineEmits<{ (event: 'close'): void }>()

const target = ref('')
const name = ref('')
const label = ref('')
const envs = ref<string[]>([])
const busy = ref(false)

const options = computed(() => props.apps.filter((app) => app.id !== props.secret?.appId && app.kind === 'worker'))
const chosen = computed(() => options.value.find((app) => app.id === target.value) ?? null)

watch(
  () => [props.open, props.secret] as const,
  ([open, secret]) => {
    if (!open || !secret) return
    busy.value = false
    target.value = options.value[0]?.id ?? ''
    name.value = secret.name
    label.value = secret.label ?? secret.name
    envs.value = savedEnvs(secret)
  },
  { immediate: true },
)

function toggle(env: string): void {
  envs.value = envs.value.includes(env) ? envs.value.filter((one) => one !== env) : [...envs.value, env]
}

const turn = useTurn(() => props.open && props.secret?.id)
watch(() => props.gone && !busy.value, (gone) => gone && props.open && emit('close'))

async function submit(): Promise<void> {
  if (!props.secret || !target.value || !name.value.trim() || !envs.value.length || busy.value) return
  busy.value = true
  const still = turn()
  const ok = await copySecret(props.secret.id, {
    appId: target.value,
    name: name.value.trim(),
    label: label.value.trim(),
    envs: envs.value,
  })
  if (!still()) return
  busy.value = false
  if (ok) emit('close')
}
</script>

<template>
  <UiSheet v-if="secret" :open="open" title="Use this key in another project" @close="emit('close')">
    <div class="space-y-6">
      <div class="rounded-lg border bg-card p-4">
        <p class="text-sm text-muted">Copied from</p>
        <p class="mono mt-1 break-all">{{ secret.name }}</p>
        <p class="text-muted">
          {{ secret.appName }}<span v-if="secret.label"> · {{ secret.label }}</span> ·
          {{ secret.envs.map((entry) => ENV_LABEL[entry.env]).join(', ') }}
        </p>
      </div>

      <label class="block">
        <span class="mb-1.5 block text-sm text-muted">Project</span>
        <Select v-model="target">
          <SelectTrigger class="w-full"><SelectValue placeholder="Choose a project" /></SelectTrigger>
          <SelectContent>
            <SelectItem v-for="app in options" class="max-md:min-h-11" :key="app.id" :value="app.id">{{ app.name }} ({{ app.worker }})</SelectItem>
          </SelectContent>
        </Select>
      </label>

      <label class="block">
        <span class="mb-1.5 block text-sm text-muted">Key name in that project</span>
        <Input v-model="name" class="mono" autocomplete="off" spellcheck="false" />
        <span class="mt-1.5 block text-xs text-faint">
          Uppercase letters, digits and underscores. This is what the Worker reads as <span class="mono">env.NAME</span>.
        </span>
      </label>

      <label class="block">
        <span class="mb-1.5 block text-sm text-muted">Your name for it</span>
        <Input v-model="label"  autocomplete="off" />
        <span class="mt-1.5 block text-xs text-faint">You can change this name later.</span>
      </label>

      <div>
        <p class="mb-2 text-sm text-muted">Environments</p>
        <div class="flex flex-wrap gap-2">
          <Button
            v-for="env in secret.envs"
            :key="env.env"
            type="button"
            size="sm"
            :variant="envs.includes(env.env) ? 'default' : 'outline'"
            :aria-pressed="envs.includes(env.env)"
            :disabled="!savedEnvs(secret).includes(env.env)"
            @click="toggle(env.env)"
          >
            {{ ENV_LABEL[env.env] }}
          </Button>
        </div>
        <p v-if="secret.envs.length > savedEnvs(secret).length" class="mt-2 text-muted">An environment that holds no saved key cannot be copied.</p>
        <p class="mt-2 text-muted">The copy is separate. Replacing one does not change the other.</p>
      </div>

      <p v-if="chosen && envs.length" class="mono text-xs break-all text-faint">{{ storeNames(chosen.slug, name || 'NAME', envs) }}</p>
    </div>

    <template #footer>
      <div class="flex items-center justify-end gap-2">
        <Button variant="ghost" type="button" @click="emit('close')">Cancel</Button>
        <Button
          type="button"
         
          :disabled="!target || !name.trim() || !envs.length || busy"
          @click="submit"
        >
          <Copy />
          {{ busy ? 'Copying…' : 'Copy the key' }}
        </Button>
      </div>
    </template>
  </UiSheet>
</template>