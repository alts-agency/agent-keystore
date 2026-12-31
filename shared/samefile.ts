interface FileAt {
  machine: string
  where_at: string
}

/** The user's folder where a path does not say whose: no name on Windows has this sign. */
const ANYONE = '*'

/**
 * A path as its drive, null when it names none, and the folders below it. Windows takes either slash and any case for one file.
 * `C:\x`, `\\?\C:\x`, `/c/x` (Git Bash) and `/mnt/c/x` (Linux on Windows) are one drive; `~`, `/Users/<name>` and `/home/<name>` are a user's folder.
 */
function parts(path: string): { drive: string | null; names: string[] } {
  const names: string[] = []
  for (const [i, name] of path.replaceAll('\\', '/').toLowerCase().split('/').entries()) {
    if (name === '~' && i === 0) names.push('users', ANYONE)
    else if (name === '..') {
      // Above a drive there is nothing.
      if (!/^[a-z]:$/.test(names.at(-1) ?? '')) names.pop()
    } else if (name && name !== '.') names.push(name)
  }
  if (names[0] === '?' || (names[0] === 'mnt' && /^[a-z]$/.test(names[1] ?? ''))) names.shift()
  const drive = /^[a-z]:?$/.test(names[0] ?? '') ? names.shift()![0]! : null
  if (!drive && names[0] === 'home') names[0] = 'users'
  return { drive, names }
}

/** In doubt it is one file, as a delete that is refused costs nothing: a drive or a user that one of the two does not name fits any. */
function samePath(one: string, other: string): boolean {
  const [a, b] = [parts(one), parts(other)]
  if (a.drive && b.drive && a.drive !== b.drive) return false
  return a.names.length === b.names.length && a.names.every((name, i) => name === b.names[i] || (i === 1 && [name, b.names[i]].includes(ANYONE)))
}

/** Whether `other` is in the key file `file`, which is on the desktop: `both` is a file on each machine. */
export const inSameFile = (file: FileAt, other: FileAt): boolean =>
  [file.machine.toLowerCase(), 'both'].includes(other.machine.toLowerCase()) && samePath(file.where_at, other.where_at)
