import { reactive } from 'vue'

// What the owner has typed into a request card, by request id then field name. It lives only in this page's memory, never in a
// prop that is logged and never in a URL, and is dropped the moment its request saves, is cancelled, expires or is dismissed.
const typed = reactive<Record<string, Record<string, string>>>({})

export function valueOf(id: string, field: string): string {
  return typed[id]?.[field] ?? ''
}
export function setValue(id: string, field: string, v: string) {
  ;(typed[id] ??= {})[field] = v
}
export function forget(id: string) {
  delete typed[id]
}
