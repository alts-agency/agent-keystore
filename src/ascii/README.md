# ASCII animals: the background, taken from someone else's work

The console's background is not drawn here. It is the ASCII wildlife engine from
[Naveen-io/ascii-animals-newtab](https://github.com/Naveen-io/ascii-animals-newtab), vendored so Keystore can
run it without a network call, a dependency or a build step of its own.

- **Source**: `Naveen-io/ascii-animals-newtab`, commit `0f2c932` (the repository's first line of credit is
  `DesignerStephen1/ascii-animals`, which is where the animals began).
- **Licence**: MIT, copyright (c) 2026 drewdi. `LICENSE` beside this file is that licence, kept with the code as
  it requires. If you copy this folder anywhere else, take `LICENSE` with it.
- **Taken unchanged**: `ink.ts`, `math.ts`, `renderer.ts`, `flock.ts`, `engine.ts`, `animals/shapes.ts`,
  `animals/cranes.ts`, `animals/koi.ts`, `animals/butterflies.ts`. Do not restyle or "fix" these files: a change
  here is a fork, and the next update from upstream stops being a copy.
- **Written here**: `animals/index.ts`, which registers three species instead of the repository's eight (the
  flock was 140 KB; the console needs a background, not a zoo).

Everything else about the look — grid, glyph ramps, silhouettes, trails, fog, hue — is theirs, set through their
own knobs (`Tuning` in `flock.ts`). `src/components/Scenery.vue` is the only place Keystore mounts it: one fixed
canvas behind the app, cranes crossing, gentle settings.
