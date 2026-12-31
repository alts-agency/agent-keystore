<script setup lang="ts">
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'

// Every console sheet: shadcn-vue's Sheet (reka-ui Dialog underneath), so focus stays inside, Escape closes and the
// page behind is inert, as the native dialog did. A slot for the body and one for the footer actions.
defineProps<{ open: boolean; title: string }>()
const emit = defineEmits<{ (event: 'close'): void }>()

// Focus goes back to what opened the sheet; when that is gone too, to the name of the page.
function afterClose(): void {
  setTimeout(() => {
    if (document.activeElement === document.body) document.querySelector<HTMLElement>('main h1[tabindex]')?.focus({ preventScroll: true })
  })
}
</script>

<template>
  <Sheet :open="open" @update:open="(value: boolean) => !value && emit('close')">
    <SheetContent
      side="right"
      class="w-full gap-0 p-0 sm:max-w-[520px] max-md:[&_button]:min-h-11 max-md:[&_button]:min-w-11 max-md:[&_input]:min-h-11"
      @close-auto-focus="afterClose"
    >
      <SheetHeader class="gap-0 border-b px-6 py-5 pr-12 max-md:pr-16">
        <SheetTitle class="truncate text-[17px] font-semibold tracking-[-0.01em]">{{ title }}</SheetTitle>
        <SheetDescription class="sr-only">{{ title }}</SheetDescription>
      </SheetHeader>
      <div class="flex-1 overflow-auto px-6 py-5 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset" tabindex="0"><slot /></div>
      <SheetFooter v-if="$slots.footer" class="mt-0 gap-0 border-t px-6 py-4"><slot name="footer" /></SheetFooter>
    </SheetContent>
  </Sheet>
</template>
