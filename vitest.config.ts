import { defineConfig } from 'vitest/config'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'

// The checks run inside workerd with a real D1 binding, because that is where the Worker runs: routing, validation,
// SQL and the mock Cloudflare store are exercised as they are in production. Only the Cloudflare API is stood in for,
// through CF_MOCK. A script of `scripts/` or `run/` runs in Node, so its checks do too: workerd cannot start one, nor the local
// server that the headers of `public/_headers` are asked of, nor a computer's own Keystore, its files or its start.
const migrations = await readD1Migrations('./worker/migrations')
const SCRIPTS = ['tests/agentpage.test.ts', 'tests/checks.test.ts', 'tests/cloudflare.test.ts', 'tests/headers.test.ts', 'tests/run*.test.ts', 'tests/keyfile.test.ts', 'tests/owncomputer.test.ts', 'tests/start.test.ts']

export default defineConfig({
  test: {
    projects: [
      {
        plugins: [
          cloudflareTest({
            miniflare: {
              bindings: {
                ENVIRONMENT: 'development',
                CF_MOCK: '1',
                CF_STORE_ID: 'store_test',
                DESKTOP_KEYS: 'C:\\Users\\anna\\keys',
                TEST_MIGRATIONS: migrations,
              },
              d1Databases: { DB: 'keystore-test' },
            },
          }),
        ],
        test: {
          name: 'worker',
          include: ['tests/**/*.test.ts'],
          exclude: SCRIPTS,
          setupFiles: ['./tests/setup.ts'],
          // Each check goes through workerd and D1, which now and then stand still for seconds on a busy machine.
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
      // Each check starts the script and a stand-in for wrangler: slow on a busy machine.
      { test: { name: 'scripts', include: SCRIPTS, testTimeout: 30_000, hookTimeout: 30_000 } },
    ],
  },
})
