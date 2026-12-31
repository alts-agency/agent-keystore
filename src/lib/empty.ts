import { computed } from 'vue'
import { onComputer } from './computer'
import { requests } from './requests'
import { state } from './store'
import { waiting } from './waiting'

/** What a new user gives to an agent, word for word. */
export const GIVE = 'Read http://localhost:5173/agent. When you need an API key, ask me for it there and use it with the Keystore command, so it never shows up in our chat.'

/**
 * What Home says while the list holds no key: on a computer's own Keystore the text for the agent, elsewhere that there is none.
 * An ask takes the text's place until it was cancelled or ran out, so the text waits for the first read of the asks.
 */
export const emptyHome = computed((): 'give' | 'none' | null => {
  if (state.keys.length || state.keysError) return null
  if (!onComputer()) return 'none'
  const asked = waiting.cards.some((card) => !['cancelled', 'expired'].includes(waiting.phase(card)))
  return !asked && (requests.loaded.value || requests.lost.value) ? 'give' : null
})
