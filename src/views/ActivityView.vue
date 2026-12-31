<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { AppWindow, ArrowUpRight, Ban, Clock, CircleAlert, Cloud, CloudOff, RotateCcw, ShieldCheck, Trash2 } from 'lucide-vue-next'
import { refresh, state } from '@/lib/store'
import { fullDate, historyColor, historyDays, historyUnder, historyWords, timeOfDay } from '@/lib/format'
import { ENV_LABEL, type ApiActivity } from '../../shared/types'
import { isShownEnv } from '@/lib/state'
import EnvTag from '@/components/EnvTag.vue'
import { Card } from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'

// A line can be written while no page of this console did it (a file key, an ask that ran out): look again on opening.
onMounted(() => void refresh())

const days = computed(() => historyDays(state.data?.activity ?? []))
const me = computed(() => state.data?.me.email ?? '')

const ICON = { create: ArrowUpRight, replace: RotateCcw, delete: Trash2, test: ShieldCheck, app: AppWindow, check: CloudOff, push: Cloud }

function mark(entry: ApiActivity) {
  const color = historyColor(entry)
  if (entry.action !== 'ask') return { icon: ICON[entry.action], color }
  return { icon: entry.state === 'failed' ? CircleAlert : entry.state === 'expired' ? Clock : Ban, color }
}
</script>

<template>
  <div class="flex flex-col gap-6">
    <section v-for="{ day, entries } in days" :key="day" class="flex flex-col gap-2">
      <h2 class="max-w-full self-start rounded-md bg-background/85 px-2 py-0.5 text-[15px] font-semibold">{{ day }}</h2>
      <Card class="gap-0 overflow-hidden py-0">
        <template v-for="(entry, i) in entries" :key="entry.id">
          <Separator v-if="i > 0" />
          <div class="flex items-start gap-3 px-4 py-3 sm:gap-4 sm:px-5">
            <span
              class="grid h-8 w-8 shrink-0 place-items-center rounded-lg"
              :style="{ background: `color-mix(in oklab, ${mark(entry).color} 12%, transparent)`, color: mark(entry).color }"
            >
              <component :is="mark(entry).icon" :size="14" />
            </span>

            <div class="min-w-0 flex-1">
              <p class="break-words text-sm">
                <span class="mono text-text">{{ entry.name }}</span>
                <span class="text-muted"> · {{ historyWords(entry) }}</span>
              </p>
              <p class="mt-0.5 break-words text-xs text-faint">
                <!-- On a phone the tag does not fit beside the time, so the environment leads this line. -->
                <span v-if="entry.env && isShownEnv(entry.env)" class="text-muted sm:hidden">{{ ENV_LABEL[entry.env] }} · </span>{{ historyUnder(entry, me) }}
              </p>
            </div>

            <EnvTag v-if="entry.env && isShownEnv(entry.env)" :env="entry.env" class="shrink-0 max-sm:hidden" />
            <span class="shrink-0 text-right text-xs text-muted" :title="fullDate(entry.at)">{{ timeOfDay(entry.at) }}</span>
          </div>
        </template>
      </Card>
    </section>

    <Card v-if="!days.length" class="gap-0 overflow-hidden py-0">
      <div class="px-6 py-16 text-center text-sm text-muted">Nothing has happened yet.</div>
    </Card>
  </div>
</template>
