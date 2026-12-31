<script setup lang="ts">
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { computed, ref, watch } from 'vue'
import { TriangleAlert } from 'lucide-vue-next'
import type { ApiSecret } from '../../shared/types'
import { ENV_LABEL } from '../../shared/types'
import { deleteSecret, toast } from '@/lib/store'
import { useTurn } from '@/lib/turn'
import UiSheet from './UiSheet.vue'

const props = defineProps<{ open: boolean; secret: ApiSecret | null; gone?: boolean }>()
const emit = defineEmits<{ (event: 'close' | 'deleted'): void }>()

const typed = ref('')
const busy = ref(false)
const error = ref<string | null>(null)

const matches = computed(() => props.secret !== null && typed.value.trim() === props.secret.name)

watch(
  () => props.open,
  (open) => {
    if (!open) return
    typed.value = ''
    busy.value = false
    error.value = null
  },
)

const turn = useTurn(() => props.open && props.secret?.id)
// A key that is gone leaves nothing to delete; while this sheet's own delete runs, its end decides.
watch(() => props.gone && !busy.value, (gone) => gone && props.open && emit('close'))

async function confirm(): Promise<void> {
  if (!props.secret || !matches.value) return
  busy.value = true
  error.value = null
  const { name } = props.secret
  const still = turn()
  const said = await deleteSecret(props.secret, typed.value.trim())
  const here = still()
  if (here) busy.value = false
  if (said === null) {
    // Closed meanwhile: the toast has said it, and where he is now stays.
    if (here) {
      emit('close')
      emit('deleted')
    }
  } else if (here && !props.gone) error.value = said
  else toast(`${name} was not deleted. ${said}`, 'bad')
}
</script>

<template>
  <UiSheet v-if="secret" :open="open" :title="`Delete ${secret.name}`" @close="emit('close')">
    <div class="space-y-5">
      <Alert variant="warn">
        <TriangleAlert />
        <AlertDescription>This deletes the key from Cloudflare. Whatever uses it stops working until you add a new one.</AlertDescription>
      </Alert>

      <ul class="divide-y overflow-hidden rounded-lg border bg-card" aria-label="What stops working">
        <li v-for="entry in secret.envs.filter((e) => e.state !== 'deleted')" :key="entry.env" class="px-4 py-2.5 break-words">
          {{ secret.appName }}, {{ ENV_LABEL[entry.env] }}
        </li>
      </ul>

      <label class="block">
        <span class="mb-1.5 block text-sm text-muted">
          Type <span class="mono break-all text-foreground">{{ secret.name }}</span> to confirm
        </span>
        <Input
          v-model="typed"
          class="mono"
          :placeholder="secret.name"
          autocomplete="off"
          spellcheck="false"
        />
      </label>

      <Alert v-if="error" variant="warn" role="alert"><AlertDescription>{{ error }}</AlertDescription></Alert>
    </div>

    <template #footer>
      <div class="flex justify-end gap-2">
        <Button variant="ghost" type="button" @click="emit('close')">Keep it</Button>
        <Button variant="outline" type="button" :disabled="!matches || busy" @click="confirm">
          {{ busy ? 'Deleting…' : 'Delete the key' }}
        </Button>
      </div>
    </template>
  </UiSheet>
</template>