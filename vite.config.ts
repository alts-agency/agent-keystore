import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { cloudflare } from '@cloudflare/vite-plugin'

// One dev server for both halves: Vite serves the Vue app, the Cloudflare plugin runs the Worker and a local D1 in
// workerd, so a secret's push, list and delete can be exercised before anything is deployed.
export default defineConfig({
  plugins: [vue(), tailwindcss(), cloudflare({ viteEnvironment: { name: 'worker' } })],
  environments: {
    worker: { build: { sourcemap: true } },
  },
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
})
