// The owner looks at two environments, Development and Live. A UAT environment still exists in the data and in the sheets that say where
// a value goes; lists, filters and pills show only these two.
export const SHOWN_ENVS = ['prod', 'dev'] as const
export const isShownEnv = (env: string): boolean => (SHOWN_ENVS as readonly string[]).includes(env)
