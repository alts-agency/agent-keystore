const NAMES: Record<string, string> = { openrouter: 'OpenRouter', openai: 'OpenAI', xai: 'xAI', github: 'GitHub' }

/** A provider's name as the provider writes it, whatever case it was recorded in. */
export function providerName(name: string | null | undefined): string | null {
  if (!name) return null
  return NAMES[name.toLowerCase()] ?? name.charAt(0).toUpperCase() + name.slice(1)
}
