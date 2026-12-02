<template>
  <div class="space-y-4">
    <UAlert v-if="info.dynamic || isDynamic" color="info" variant="subtle" icon="i-lucide-info" :description="t('backups.server.dynamic')" />
    <template v-else>
      <UCard>
        <template #header><div class="font-semibold">{{ t('backups.server.plans') }}</div></template>
        <div v-if="!overview" class="text-sm text-muted">{{ t('common.loading') }}</div>
        <div v-else-if="!plans.length" class="flex flex-wrap items-center gap-3 text-sm">
          <span class="text-muted">{{ t('backups.server.noPlan') }}</span>
          <UButton size="sm" icon="i-lucide-plus" :label="t('backups.server.createPlan')" @click="planOpen = true" />
        </div>
        <div v-else class="divide-y divide-default">
          <div v-for="p in plans" :key="p.id" class="flex flex-wrap items-center justify-between gap-2 py-2">
            <div class="min-w-0">
              <div class="font-medium">{{ p.name }} <UBadge size="sm" color="neutral" variant="subtle" :label="p.mode === 'incremental' ? t('backups.plan.incremental') : t('backups.plan.archive')" /></div>
              <div class="text-xs text-muted">{{ p.targets.map(targetName).join(', ') }} · {{ p.schedule ? `cron ${p.schedule.cron}` : t('backups.manual') }} · {{ t('backups.nextRun') }}: {{ fmtDate(p.nextRun) }}</div>
            </div>
            <UButton size="xs" icon="i-lucide-play" :label="t('backups.runNow')" :loading="running === p.id" @click="run(p)" />
          </div>
        </div>
        <pre v-if="log.length" class="mt-2 max-h-48 overflow-auto rounded bg-elevated p-2 text-xs whitespace-pre-wrap">{{ log.join('\n') }}</pre>
      </UCard>

      <UCard>
        <template #header>
          <div class="flex items-center justify-between gap-2">
            <div class="font-semibold">{{ t('backups.server.backups') }}</div>
            <div class="flex gap-2">
              <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-refresh-cw" :loading="loading" @click="loadSnaps(true)" />
              <UButton size="xs" color="warning" variant="soft" icon="i-lucide-history" :label="t('backups.restoreFrom')" :disabled="!snaps.length" @click="restoreOpen = true" />
            </div>
          </div>
        </template>
        <div v-if="!snaps.length" class="text-sm text-muted">{{ loading ? t('common.loading') : t('backups.restore.noBackups') }}</div>
        <div v-else class="divide-y divide-default">
          <div v-for="s in snaps.slice(0, 30)" :key="s.target + s.id" class="flex flex-wrap items-center justify-between gap-2 py-1.5 text-sm">
            <span class="flex items-center gap-2">
              {{ fmtDate(s.time) }}
              <UBadge size="sm" color="neutral" variant="subtle" :label="s.kind === 'restic' ? t('backups.restore.incremental') : t('backups.restore.archive')" />
              <UBadge v-if="s.safety" size="sm" color="warning" variant="subtle" :label="t('backups.server.safetyTag')" />
            </span>
            <span class="flex items-center gap-2 text-xs text-muted">
              {{ targetName(s.target) }} · {{ fmtBytes(s.size) }}
              <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-download" :to="downloadUrl(s)" external target="_blank" />
            </span>
          </div>
        </div>
      </UCard>
    </template>
    <BackupPlanEditor v-model:open="planOpen" :plan="null" :overview="overview" :default-excludes="defaults" :preset-sources="[`server:${id}`]" @saved="loadOverview" />
    <BackupRestoreDialog v-model:open="restoreOpen" :source="`server:${id}`" :label="info.name" :targets="overview?.targets || []" :safety-enabled="overview?.safety?.enabled && overview?.safety?.on?.restore" @restored="() => { loadSnaps(); emit('changed') }" />
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{ id: string; info: any }>()
const emit = defineEmits<{ changed: [] }>()
const { t, fmtDate, fmtBytes } = useT()
const { get, post, waitJob } = useApi()
const overview = ref<any>(null)
const defaults = ref<string[]>([])
const snaps = ref<any[]>([])
const loading = ref(false)
const running = ref<string | null>(null)
const log = ref<string[]>([])
const planOpen = ref(false)
const restoreOpen = ref(false)
const isDynamic = computed(() => !!overview.value?.servers?.find((s: any) => s.id === props.id)?.dynamic)
const plans = computed(() => (overview.value?.plans || []).filter((p: any) => p.sources.includes(`server:${props.id}`)))
const targetName = (id: string) => overview.value?.targets?.find((x: any) => x.id === id)?.name || id
const downloadUrl = (s: any) => `/api/v1/backups/download?${new URLSearchParams({ target: s.target, snapshot: s.id })}`

async function loadOverview () { try { overview.value = await get('/backups') } catch {} }
async function loadSnaps (refresh = false) {
  loading.value = true
  try { snaps.value = await get('/backups/snapshots', { source: `server:${props.id}`, refresh: refresh ? 1 : undefined }) } catch {} finally { loading.value = false }
}
onMounted(async () => {
  loadOverview()
  loadSnaps()
  defaults.value = (await get('/backups/types').catch(() => null))?.defaultExcludes || []
})
async function run (p: any) {
  running.value = p.id
  log.value = []
  try { await waitJob(await post(`/backups/plans/${p.id}/run`, { sources: [`server:${props.id}`] }), l => log.value.push(...l)) } catch {} finally { running.value = null; loadSnaps(); loadOverview() }
}
</script>
