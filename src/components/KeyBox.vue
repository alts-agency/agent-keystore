<script setup lang="ts">
import { nextTick, onMounted, ref, useId, useTemplateRef } from 'vue'
import { Eye, EyeOff } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { focusIsFree } from '@/lib/focus'
import { inView } from '@/lib/inview'

// The one box a key is pasted into: masked, with an eye, and left alone by password managers. `polite`: it takes the focus
// only when that is on nothing and the box is on screen. `reveal`: he came for this box, so it is brought on screen too.
const props = defineProps<{ label: string; hint: string; placeholder: string; invalid?: boolean; autofocus?: boolean; polite?: boolean; reveal?: boolean }>()
const value = defineModel<string>({ required: true })

const id = useId()
const shown = ref(false)
const input = useTemplateRef<HTMLInputElement>('input')
onMounted(() => {
  if (!props.autofocus) return
  void nextTick(() => {
    if (!input.value || (props.polite && !focusIsFree(input.value))) return
    input.value.focus({ preventScroll: true })
    if (props.reveal && !inView(input.value)) input.value.scrollIntoView({ block: 'center' })
  })
})

/** A one-line box drops line breaks, and with them the sign that more than the key was copied. */
function onPaste(event: ClipboardEvent) {
  const text = event.clipboardData?.getData('text').trim() ?? ''
  if (!/[\r\n]/.test(text)) return
  event.preventDefault()
  value.value = text
}
</script>

<template>
  <div class="grid gap-2">
    <label :for="id" class="text-[13px] font-semibold">{{ label }}</label>
    <div class="flex gap-2">
      <input
        :id="id"
        ref="input"
        v-model="value"
        type="text"
        autocomplete="off"
        autocapitalize="off"
        autocorrect="off"
        spellcheck="false"
        data-lpignore="true"
        data-1p-ignore="true"
        data-bwignore="true"
        data-form-type="other"
        :placeholder="placeholder"
        :aria-describedby="`${id}-hint`"
        :aria-invalid="invalid ? 'true' : undefined"
        class="mono h-12 min-w-0 flex-1 rounded-md border border-faint bg-[#0a0d0f] px-3 text-sm outline-none placeholder:font-sans placeholder:text-faint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-invalid:border-warn"
        :class="[shown ? '' : '[-webkit-text-security:disc]', reveal && 'focus-visible:outline-solid']"
        @paste="onPaste"
      />
      <Button type="button" variant="outline" size="icon-lg" class="h-12 w-12" :aria-label="shown ? 'Hide what you typed' : 'Show what you typed'" :aria-pressed="shown" @click="shown = !shown">
        <EyeOff v-if="shown" /><Eye v-else />
      </Button>
    </div>
    <p :id="`${id}-hint`" class="text-xs text-muted">{{ hint }}</p>
  </div>
</template>
