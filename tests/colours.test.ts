import { expect, it } from 'vitest'

// Red means one thing in the console: the provider refused the key. The parts that draw it are read as they are written.
const FILES = import.meta.glob<string>(
  [
    '../src/App.vue',
    '../src/views/{ActivityView,HomeView}.vue',
    '../src/components/{DeleteSheet,ElsewhereRow,EnvTag,KeyBox,KeyPage,PushPage,ReplacePage,ReplaceSteps,RequestCard,UnusedKeys}.vue',
    '../src/components/ui/{alert,button}/index.ts',
  ],
  { query: '?raw', import: 'default', eager: true },
)
const lines = (pattern: RegExp) =>
  Object.entries(FILES).flatMap(([file, code]) => code.split('\n').filter((line) => pattern.test(line)).map((line) => ({ file: file.split('/').pop()!, line })))

it('red words stand only where a provider refused the key', () => {
  const red = lines(/(text|border|bg)-bad\b/)
  expect(red.map(({ file }) => file).sort()).toEqual(['ReplaceSteps.vue', 'RequestCard.vue'])
  for (const { line } of red) expect(line).toMatch(/tested === 'refused'.*text-bad/)
})

it('no alert, no button and not the paste box is red', () => {
  expect(lines(/\bdestructive\b/).filter(({ file }) => file.endsWith('.vue'))).toEqual([])
  // The variant itself is gone, so no other page can ask for it.
  expect(lines(/^\s*destructive:/)).toEqual([])
})

it('an environment is its word in the one grey tag, without the short name', () => {
  for (const part of ['KeyPage', 'ReplaceSteps', 'RequestCard']) {
    const code = FILES[`../src/components/${part}.vue`]
    if (!code) continue
    expect(code).toContain('<EnvTag ')
    expect(code).not.toMatch(/\{\{ (p|place)\.(env|label) \}\}/)
  }
})
