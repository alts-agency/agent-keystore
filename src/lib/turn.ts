import { watch } from 'vue'

/**
 * What a sheet starts may act on it only while it is still open for the same key. `openFor` names what the sheet is open
 * for, or is false. Call the result as the work starts; what it returns says at the end whether that sheet is still there.
 */
export function useTurn(openFor: () => string | false | null | undefined): () => () => boolean {
  let turn = 0
  watch(openFor, () => turn++, { flush: 'sync' })
  return () => {
    const mine = turn
    return () => mine === turn && !!openFor()
  }
}
