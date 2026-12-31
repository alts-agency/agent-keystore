import { expect, it } from 'vitest'

const FILES = import.meta.glob<string>('../worker/*.ts', { query: '?raw', import: 'default', eager: true })

it('every name that requests.ts and tokens.ts export is used by the Worker', () => {
  const code = Object.values(FILES).join('\n')
  const exported = ['../worker/requests.ts', '../worker/tokens.ts'].flatMap((file) =>
    [...FILES[file].matchAll(/^export (?:async )?(?:function|const|type|interface|class) (\w+)/gm)].map((match) => match[1]),
  )
  expect(exported).toContain('placeStatements')
  expect(exported.filter((name) => code.split(new RegExp(`\\b${name}\\b`)).length < 3)).toEqual([])
})
