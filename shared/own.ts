/** The `machine` of a place on the computer that a computer's own Keystore runs on. */
export const THIS_COMPUTER = 'this computer'

/** On every call the Node part passes on: the keys folder it saves into, through `encodeURIComponent`, as a header takes no `é`. */
export const KEYS_HEADER = 'x-keystore-keys'

/** The sentence of a refusal, at both guards. */
export const NOT_OWN = 'only Keystore itself, at its own address on this computer, is answered'

/**
 * Whether a computer's own Keystore may answer this call. It has no sign-in, so any page open in the browser could call it:
 * it is called by its own address (a name that only leads to 127.0.0.1 is another site's), and no page of another site or
 * port asks. Opening it from a link elsewhere is let through, for a page alone: never in a frame, never the API.
 * `address` is the one the caller used. Only the Node part knows which `port` is its own; the Worker leaves it out.
 */
export function isOwn(address: URL, header: (name: string) => string | null | undefined, port?: number): boolean {
  if (address.hostname !== 'localhost' && address.hostname !== '127.0.0.1') return false
  if (port !== undefined && Number(address.port || 80) !== port) return false
  const origin = header('origin')
  if (origin && origin !== address.origin) return false
  const site = header('sec-fetch-site')
  if (site !== 'cross-site' && site !== 'same-site') return true
  return header('sec-fetch-mode') === 'navigate' && header('sec-fetch-dest') === 'document' && !address.pathname.startsWith('/api/')
}
