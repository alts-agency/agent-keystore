<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'
import { ArrowLeft, Cloud, ExternalLink, LoaderCircle } from 'lucide-vue-next'
import { closePush, state } from '@/lib/store'
import { createPush, keyFile } from '@/lib/push'
import { headline } from '@/lib/keypage'
import { useKeepFocus } from '@/lib/focus'
import EnvTag from '@/components/EnvTag.vue'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

// Putting the key of one file into a Worker, on a computer's own Keystore: one card that signs in at Cloudflare, asks which Worker
// reads the key, and pushes it.
const env = state.pushing!
const page = createPush(state.keyId!, env)
const THUMB = 'max-md:min-h-11'
const ROW = 'flex min-h-12 cursor-pointer items-center gap-3 rounded-md border px-4 py-2 has-checked:border-primary has-focus-visible:ring-3 has-focus-visible:ring-ring/50 max-sm:px-3'
const RADIO = 'size-4 shrink-0 cursor-pointer appearance-none rounded-full border border-faint outline-none checked:border-5 checked:border-primary'
/** Each environment has a value of its own, so the card says which one it pushes when there are two. */
const named = computed(() => !!page.key && !!keyFile(page.key, 'prod') && !!keyFile(page.key, 'dev'))
const what = computed(() => (page.key ? headline(page.key, null).what : ''))
/** The sentence that has the focus once it is there. */
const problem = computed(() => (page.phase === 'choice' ? (page.takenWords ?? page.fault) : page.fault))

const root = useTemplateRef<HTMLDivElement>('root')
const heading = useTemplateRef<HTMLHeadingElement>('heading')
useKeepFocus(root, () => `${page.phase} ${page.pushing}`)

let left = false
/** Back to the key's page, once: the browser goes back a moment after the press. */
function close() {
  if (left) return
  left = true
  page.leave()
  closePush()
}
async function push(replace = false) {
  if (await page.push(replace)) close()
}
onMounted(() => {
  heading.value?.focus({ preventScroll: true })
  // The key is gone, or this environment has no file: its page says what there is.
  watch(() => !page.file, (gone) => gone && close(), { immediate: true })
  if (!left) void page.load()
})
onBeforeUnmount(() => {
  left = true
  page.leave()
})
</script>

<template>
  <div ref="root" class="flex flex-col gap-4">
    <div class="-mx-3 -my-2 flex flex-col gap-3 rounded-lg bg-background/85 px-3 py-2">
      <a :href="`/keys/${state.keyId}`" :class="THUMB" class="inline-flex min-h-8 min-w-11 items-center gap-2 self-start text-[13px] text-muted hover:text-foreground" @click.exact.prevent="close">
        <ArrowLeft class="size-[15px] shrink-0" aria-hidden="true" />Back to the key
      </a>
      <div v-if="page.key">
        <h1 ref="heading" tabindex="-1" data-head class="text-[19px] leading-7 font-semibold break-words outline-none">{{ what }}</h1>
        <p v-if="what !== page.key.key" class="mono mt-1 text-xs break-all text-muted">{{ page.key.key }}</p>
      </div>
    </div>

    <Skeleton v-if="!page.key || page.phase === 'reading'" class="h-48 w-full" />

    <section v-else class="grid gap-5 rounded-lg border bg-card p-5 text-sm" aria-labelledby="push">
      <div class="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <h2 id="push" tabindex="-1" :data-now="problem || page.phase === 'waiting' || page.pushing ? undefined : ''" class="min-w-0 text-[15px] font-semibold break-words outline-none">Push {{ page.key.key }} to Cloudflare</h2>
        <EnvTag v-if="named" :env="env" />
      </div>

      <template v-if="page.phase === 'signin'">
        <p>Your Worker gets the key. It stays on this computer too.</p>
        <Alert v-if="problem" variant="warn" role="alert" tabindex="-1" data-now class="outline-none"><AlertDescription>{{ problem }}</AlertDescription></Alert>
        <div class="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" :class="THUMB" class="text-muted" @click="close">Later</Button>
          <Button :class="THUMB" @click="page.signIn()"><Cloud />Sign in at Cloudflare</Button>
        </div>
      </template>

      <template v-else-if="page.phase === 'waiting'">
        <p tabindex="-1" data-now role="status" class="flex items-start gap-2 outline-none">
          <LoaderCircle class="mt-0.5 size-[15px] shrink-0 animate-spin text-muted motion-reduce:animate-none" aria-hidden="true" />Finish the sign-in in the browser tab that opened.
        </p>
        <p v-if="page.address" class="flex flex-wrap items-center gap-x-2 text-muted">
          No tab opened?
          <a :href="page.address" target="_blank" rel="noopener noreferrer" :class="THUMB" class="inline-flex items-center gap-1 text-foreground underline underline-offset-4">Open the sign-in page<ExternalLink class="size-[15px]" aria-hidden="true" /></a>
        </p>
        <div class="flex justify-end"><Button variant="ghost" :class="THUMB" class="text-muted" @click="close">Later</Button></div>
      </template>

      <form v-else-if="page.phase === 'account'" class="grid gap-5" @submit.prevent="page.account && page.look()">
        <fieldset class="grid min-w-0 gap-2">
          <legend class="pb-2 text-[13px] font-semibold">Which account?</legend>
          <label v-for="one in page.accounts" :key="one.id" :class="ROW"><input v-model="page.account" type="radio" name="account" :value="one.id" :class="RADIO" /><span class="min-w-0 break-words">{{ one.name }}</span></label>
        </fieldset>
        <div class="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" :class="THUMB" class="text-muted" @click="close">Later</Button>
          <Button type="submit" :class="THUMB" :disabled="!page.account">Next</Button>
        </div>
      </form>

      <!-- Enter in the box never replaces: only the press on `Replace it` does. -->
      <form v-else-if="page.phase === 'choice'" class="grid gap-5" novalidate @submit.prevent="push()">
        <fieldset class="grid min-w-0 gap-5" :disabled="page.pushing">
          <div role="radiogroup" aria-labelledby="which" class="grid gap-2">
            <p id="which" class="text-[13px] font-semibold">Which Worker reads it?</p>
            <label v-for="one in page.workers" :key="one" :class="ROW"><input v-model="page.worker" type="radio" name="worker" :value="one" :class="RADIO" /><span class="min-w-0 break-all">{{ one }}</span></label>
          </div>
          <div class="grid gap-2">
            <label for="push-name" class="text-[13px] font-semibold">Its name in the Worker</label>
            <input
              id="push-name"
              v-model="page.name"
              type="text"
              autocomplete="off"
              autocapitalize="off"
              autocorrect="off"
              spellcheck="false"
              :aria-invalid="page.nameFault ? 'true' : undefined"
              aria-describedby="push-name-fault"
              class="mono h-11 w-full min-w-0 rounded-md border border-faint bg-[#0a0d0f] px-3 text-[15px] outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-50 aria-invalid:border-warn"
            />
            <p id="push-name-fault" class="text-xs text-balance text-warn empty:hidden" role="status">{{ page.nameFault }}</p>
          </div>
        </fieldset>
        <p v-if="page.leaves" class="text-balance break-words">{{ page.leaves }}</p>
        <Alert v-if="problem" variant="warn" role="alert" tabindex="-1" data-now class="outline-none"><AlertDescription class="text-balance break-words">{{ problem }}</AlertDescription></Alert>
        <p v-if="page.pushing" tabindex="-1" data-now role="status" class="flex items-center gap-2 text-muted outline-none">
          <LoaderCircle class="size-[15px] animate-spin motion-reduce:animate-none" aria-hidden="true" />Pushing
        </p>
        <div class="flex flex-wrap justify-end gap-2">
          <Button v-if="page.fault" type="button" variant="ghost" :class="THUMB" class="mr-auto -ml-4 text-muted max-sm:w-full max-sm:justify-start" @click="page.signIn()">Sign in at Cloudflare</Button>
          <Button type="button" variant="ghost" :class="THUMB" class="text-muted" @click="close">Later</Button>
          <Button v-if="page.takenWords" type="button" :class="THUMB" @click="push(true)">Replace it</Button>
          <Button v-else type="submit" :class="THUMB" :disabled="page.pushing || !page.worker || !!page.nameFault">{{ page.fault ? 'Push again' : 'Push' }}</Button>
        </div>
      </form>

      <template v-else>
        <p v-if="page.phase === 'none'">This Cloudflare account has no Worker yet.</p>
        <Alert v-else variant="warn" role="alert" tabindex="-1" data-now class="outline-none"><AlertDescription>{{ problem }}</AlertDescription></Alert>
        <div class="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" :class="THUMB" class="mr-auto -ml-4 text-muted max-sm:w-full max-sm:justify-start" @click="page.signIn()">Sign in at Cloudflare</Button>
          <Button variant="ghost" :class="THUMB" class="text-muted" @click="close">Later</Button>
          <Button :class="THUMB" @click="page.look()">Look again</Button>
        </div>
      </template>
    </section>
  </div>
</template>
