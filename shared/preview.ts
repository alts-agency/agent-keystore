// The short form of a value: enough to recognise it, never enough to use it. One rule, used by the Worker when it
// saves a secret and by the sheet while the owner is still typing, so what they see is what the console will keep.

const BULLETS = '\u2022'.repeat(6)

export function preview(value: string): string {
  const trimmed = value.trim()
  const url = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]+)/.exec(trimmed)
  if (url) {
    return `${url[1]}/${BULLETS}${trimmed.length > 4 ? trimmed.slice(-4) : ''}`
  }
  if (trimmed.length <= 14) {
    return BULLETS + (trimmed.length > 4 ? trimmed.slice(-4) : '')
  }
  return trimmed.slice(0, 6) + BULLETS + trimmed.slice(-4)
}
