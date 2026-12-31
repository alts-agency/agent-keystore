/**
 * Whether this is the console of a computer's own Keystore: `computer/vite.config.ts` puts the value into its build, so the
 * console knows it before the Worker has answered. A test sets it with `vi.stubEnv`.
 */
export const onComputer = (): boolean => import.meta.env.VITE_COMPUTER === '1'
