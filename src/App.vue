<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { Activity, House, KeySquare } from 'lucide-vue-next'
import Mark from '@/components/Mark.vue'
import Scenery from '@/components/Scenery.vue'
import { Toaster } from '@/components/ui/sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import DeleteSheet from '@/components/DeleteSheet.vue'
import CloneSheet from '@/components/CloneSheet.vue'
import HomeView from '@/views/HomeView.vue'
import KeyPage from '@/components/KeyPage.vue'
import PushPage from '@/components/PushPage.vue'
import ReplacePage from '@/components/ReplacePage.vue'
import ActivityView from '@/views/ActivityView.vue'
import TokensView from '@/views/TokensView.vue'
import { follow, go, leaveKey, loadFailed, openKey, openKeyReplace, openPush, openReplace, pathNow, refresh, state, type View } from '@/lib/store'
import { onComputer } from '@/lib/computer'
import { startRequests } from '@/lib/requests'
import { waiting as asks } from '@/lib/waiting'
import type { ApiSecret } from '../shared/types'

const deleting = ref(false)
const picked = ref<ApiSecret | null>(null)
const cloneTarget = ref<ApiSecret | null>(null)

type NavItem = { view: View; label: string; icon: typeof House }
const NAV: NavItem[] = [{ view: 'home', label: 'Home', icon: House }]
/** Opened rarely, so at the bottom of the menu. A computer's own Keystore needs no tokens. */
const QUIET: NavItem[] = [
  ...(onComputer() ? [] : [{ view: 'tokens' as const, label: 'Agent tokens', icon: KeySquare }]),
  { view: 'history', label: 'History', icon: Activity },
]

const heading = computed(() => [...NAV, ...QUIET].find((item) => item.view === state.view)!.label)
const waiting = asks.needing
const keyRow = computed(() => state.keys.find((k) => k.id === state.keyId))
/** The Cloudflare record behind the key's page: only such a key can be replaced, copied or deleted. */
const keySecret = computed(() => state.data?.secrets.find((s) => s.id === state.keyId) ?? null)

/** The key a sheet was opened for is no longer there. */
const gone = (secret: ApiSecret | null) => secret !== null && !state.data?.secrets.some((s) => s.id === secret.id)

function openDelete(secret: ApiSecret): void {
  picked.value = secret
  deleting.value = true
}

function openClone(secret: ApiSecret): void {
  cloneTarget.value = secret
}

function onAddress(): void {
  follow(window.location.pathname, window.location.hash)
  // An old path or #hash is rewritten to the address of the page it lands on.
  if (window.location.pathname !== pathNow() || window.location.hash) window.history.replaceState(window.history.state, '', pathNow() + window.location.search)
}

function afterDelete(): void {
  state.listPlace = null
  state.searchNext = true
  leaveKey()
}

// A sheet belongs to the page it was opened on: at another address it closes and drops what was typed.
watch([() => state.view, () => state.keyId], () => {
  deleting.value = false
  cloneTarget.value = null
})

watch([() => state.view, () => keyRow.value?.key, waiting], () => {
  document.title = (waiting.value ? '(' + waiting.value + ') ' : '') + (keyRow.value?.key ?? heading.value) + ' · Keystore'
}, { immediate: true })

onMounted(() => {
  // On a low window the browser would put back a scroll place of its own, after the page has found its one.
  window.history.scrollRestoration = 'manual'
  onAddress()
  window.addEventListener('popstate', onAddress)
  startRequests()
  void refresh()
})

onBeforeUnmount(() => window.removeEventListener('popstate', onAddress))
</script>

<template>
  <!-- On a low window (400% zoom, a phone on its side) the menu and the header scroll away with the page. -->
  <div class="flex h-full flex-col md:flex-row low:h-auto low:min-h-full">
    <Scenery :ready="!state.loading" />
    <!-- Under md the menu is a block above the page, never over it, with targets a thumb can hit. -->
    <nav
      class="relative z-10 flex shrink-0 flex-wrap items-center gap-1 border-b bg-rail p-2 md:w-[200px] md:flex-col md:flex-nowrap md:items-stretch md:overflow-y-auto md:border-r md:border-b-0 md:px-3 md:py-4 md:low:sticky md:low:top-0 md:low:h-dvh max-md:low:overflow-visible"
      aria-label="Keystore"
    >
      <button type="button" data-view="home" class="flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-2 text-sm font-semibold md:mb-3" @click="go('home')">
        <Mark :size="28" aria-hidden="true" />Keystore
      </button>
      <div
        v-for="(group, i) in [NAV, QUIET]"
        :key="i"
        class="contents md:flex md:flex-col md:gap-1"
        :class="i ? 'md:mt-auto md:border-t md:pt-3' : ''"
      >
        <button
          v-for="item in group"
          :key="item.view"
          type="button"
          :data-view="item.view"
          class="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 text-left text-[13px] whitespace-nowrap md:min-h-9"
          :class="state.view === item.view ? 'bg-primary/12 text-primary' : 'text-muted-foreground hover:bg-secondary hover:text-foreground'"
          :aria-current="state.view === item.view ? 'page' : undefined"
          @click="go(item.view)"
        >
          <component :is="item.icon" class="size-[15px] shrink-0" aria-hidden="true" />
          {{ item.label }}
          <span
            v-if="item.view === 'home' && waiting"
            class="min-w-5 rounded-md bg-primary px-1 text-center text-xs font-semibold text-primary-foreground md:ml-auto"
          >{{ waiting }}<span class="sr-only"> waiting</span></span>
        </button>
      </div>
    </nav>

    <main class="relative z-10 min-h-0 min-w-0 flex-1 overflow-auto max-md:low:flex-none low:overflow-visible">
      <div
        class="pointer-events-none fixed inset-x-0 top-0 h-[240px]"
        style="background: radial-gradient(60% 100% at 22% 0%, rgb(217 169 78 / 0.07), transparent 70%)"
      />

      <header class="sticky top-0 z-20 border-b bg-background/80 backdrop-blur low:static">
        <p v-if="state.data?.mock" class="border-b bg-secondary px-4 py-1.5 text-xs text-balance text-warn sm:px-8">{{ state.data.unconnected ? 'Not connected to Cloudflare: Keystore saves nothing' : 'Test mode: nothing reaches Cloudflare' }}</p>
        <div v-if="!state.keyId" class="mx-auto flex max-w-[1180px] flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3.5 sm:px-8 sm:py-4">
          <h1 tabindex="-1" class="min-w-0 flex-1 outline-none text-[19px] leading-6 font-semibold tracking-[-0.02em]">{{ heading }}</h1>
        </div>
      </header>

      <div class="relative mx-auto max-w-[1180px] px-4 py-6 sm:px-8 sm:py-7">
        <div v-if="state.loading" class="flex flex-col gap-3" role="status" aria-label="Loading Keystore">
          <Skeleton class="h-20 w-full" />
          <Skeleton class="h-10 w-full" />
          <Skeleton class="h-48 w-full" />
        </div>

        <Alert v-else-if="state.error !== null" variant="warn" role="alert">
          <AlertDescription>
            <p>{{ loadFailed() }}</p>
            <p v-if="state.error" class="text-xs">{{ state.error }}</p>
          </AlertDescription>
        </Alert>

        <template v-else-if="state.data">
          <ReplacePage v-if="state.keyId && state.replacing" :key="state.keyId" />
          <PushPage v-else-if="state.keyId && state.pushing" :key="`${state.keyId} ${state.pushing}`" />
          <KeyPage v-else-if="state.keyId" :key="state.keyId" :key-row="keyRow" :secret="keySecret" @replace="openReplace" @push="openPush" @copy="openClone" @remove="openDelete" />
          <HomeView v-else-if="state.view === 'home'" @open="(k, box) => openKey(k.id, box)" @replace="(k, box) => openKeyReplace(k.id, box)" />
          <TokensView v-else-if="state.view === 'tokens'" />
          <ActivityView v-else />
        </template>
      </div>
    </main>

    <DeleteSheet :open="deleting" :secret="picked" :gone="gone(picked)" @close="deleting = false" @deleted="afterDelete" />
    <CloneSheet :open="cloneTarget !== null" :secret="cloneTarget" :gone="gone(cloneTarget)" :apps="state.data?.apps ?? []" @close="cloneTarget = null" />
    <Toaster theme="dark" position="bottom-center" />
  </div>
</template>
