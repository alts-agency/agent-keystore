import type { Animal } from '../flock'
import { butterflies } from './butterflies'
import { cranes } from './cranes'
import { koi } from './koi'

/** The species Keystore carries; the rest of the flock stays in the repository this came from (see ../README.md). */
export const ANIMALS = { butterflies, koi, cranes } satisfies Record<string, Animal<any>>

export type AnimalKey = keyof typeof ANIMALS
