// One module for every background Keystore draws: the console and the desk page both call startScene() and get one of
// seven ASCII scenes, a new one on each load. butterflies, koi and cranes run on the vendored engine in ../ascii
// (Naveen-io/ascii-animals-newtab, MIT); alpine dawn, deep reef, edge orbit and aurora fjord are pieces of
// ascii.rest (bas3line/ascii, MIT) drawn by its own mount(), vendored here beside their licence. Nothing is fetched.
import { AnimalEngine } from '@/ascii/engine'
import type { AnimalKey } from '@/ascii/animals'
import { mount } from './mount'
import type { Piece } from './types'
import * as alpineDawn from './alpine-dawn'
import * as deepReef from './deep-reef'
import * as edgeOrbit from './edge-orbit'
import * as auroraFjord from './aurora-fjord'

const ANIMAL_SCENES = ['butterflies', 'koi', 'cranes'] as const satisfies readonly AnimalKey[]
const PIECES = {
  'alpine-dawn': alpineDawn,
  'deep-reef': deepReef,
  'edge-orbit': edgeOrbit,
  'aurora-fjord': auroraFjord,
} as const satisfies Record<string, Piece>

export const SCENE_NAMES = [...ANIMAL_SCENES, ...(Object.keys(PIECES) as (keyof typeof PIECES)[])] as const
export type SceneName = (typeof SCENE_NAMES)[number]

/** A new scene on each load; `?scene=koi` pins one (for checking a scene by eye). */
export const randomScene = (): SceneName => {
  const pinned = new URLSearchParams(location.search).get('scene')
  if (pinned && (SCENE_NAMES as readonly string[]).includes(pinned)) return pinned as SceneName
  return SCENE_NAMES[Math.floor(Math.random() * SCENE_NAMES.length)]
}

/**
 * Draws a scene on one canvas filling `host`, behind everything. Returns a stop function. The animals paint their own
 * near-black ground and fill the canvas; a piece has a fixed picture shape, so its canvas is sized to cover the host
 * (like background-size: cover) and centred. A scrim keeps text readable over the bright scenes.
 */
export function startScene(host: HTMLElement, name: SceneName = randomScene()): () => void {
  const canvas = document.createElement('canvas')
  canvas.setAttribute('aria-hidden', 'true')
  canvas.dataset.scene = name
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;'
  host.dataset.scene = name
  host.append(canvas)

  if ((ANIMAL_SCENES as readonly string[]).includes(name)) {
    const engine = new AnimalEngine(canvas, {
      animal: name as AnimalKey,
      theme: 'dark',
      tuning: { density: 0.5, speed: 0.5, fog: 0.6, grid: 0.35, trail: 0.6 },
    })
    return () => {
      engine.destroy()
      canvas.remove()
    }
  }

  const piece = PIECES[name as keyof typeof PIECES]
  const { cols, rows, cell = 2 } = piece.meta
  const ratio = cols / (rows * cell)
  // Cover: as wide as the host, or as wide as its height needs, whichever is more; centred by transform.
  canvas.style.cssText = `position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);pointer-events:none;width:max(100%, calc(${ratio} * 100cqh));`
  host.style.containerType = 'size'
  const stop = mount(canvas, piece)
  return () => {
    stop()
    canvas.remove()
  }
}
