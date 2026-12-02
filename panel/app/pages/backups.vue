<template>
  <UDashboardPanel id="backups">
    <template #header>
      <UDashboardNavbar :title="t('backups.title')"><template #leading><UDashboardSidebarCollapse /></template>
        <template #right>
          <div class="flex gap-2">
            <UButton color="neutral" variant="soft" icon="i-lucide-hard-drive" :label="t('backups.newTarget')" @click="editTarget(null)" />
            <UButton icon="i-lucide-plus" :label="t('backups.newPlan')" @click="editPlan(null)" />
          </div>
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <div v-if="data" class="space-y-4">
        <UAlert v-if="data.warnings.length" color="warning" variant="subtle" icon="i-lucide-triangle-alert" :title="t('backups.warnings')">
          <template #description>
            <ul class="list-disc pl-4">
              <li v-for="(w, i) in data.warnings" :key="i">{{ w.message }}</li>
            </ul>
          </template>
        </UAlert>
        <UAlert v-if="!data.targets.filter((x: any) => !x.auto).length && !data.plans.length" color="info" variant="subtle" icon="i-lucide-info" :description="t('backups.empty')" />
        <div v-if="data.queue.current" class="flex items-center gap-2 text-sm text-muted"><UIcon name="i-lucide-loader-circle" class="animate-spin" /> {{ t('backups.queue', { what: data.queue.current, n: data.queue.waiting }) }}</div>

        <UTabs v-model="tab" :items="tabs" variant="link" :unmount-on-hide="true" :ui="{ list: 'overflow-x-auto', trigger: 'shrink-0 grow-0' }">
          <!-- overview: the latest backup of every source -->
          <template #overview>
            <UCard>
              <template #header><div class="font-semibold">{{ t('backups.latest') }}</div></template>
              <div class="divide-y divide-default">
                <div v-for="s in sourcesList" :key="s.source" class="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div class="min-w-0">
                    <div class="font-medium">{{ s.label }}</div>
                    <div class="text-xs text-muted">{{ s.latest ? `${t('backups.last')}: ${fmtDate(s.latest.time)} · ${s.latest.count} ${t('backups.count')}` : t('backups.none') }}<template v-if="s.plans.length"> · {{ s.plans.join(', ') }}</template></div>
                  </div>
                  <UButton v-if="s.latest" size="xs" color="neutral" variant="soft" icon="i-lucide-history" :label="t('backups.restoreFrom')" @click="openRestore(s.source, s.label)" />
                </div>
                <div v-if="!sourcesList.length" class="py-2 text-sm text-muted">{{ t('backups.noPlans') }}</div>
              </div>
            </UCard>
            <UCard class="mt-4">
              <template #header><div class="font-semibold">{{ t('backups.tabs.runs') }}</div></template>
              <BackupRuns :runs="data.runs.slice(0, 12)" :targets="data.targets" :plans="data.plans" />
            </UCard>
          </template>

          <!-- plans -->
          <template #plans>
            <div class="space-y-3">
              <div v-if="!data.plans.length" class="text-sm text-muted">{{ t('backups.noPlans') }}</div>
              <UCard v-for="p in data.plans" :key="p.id">
                <div class="flex flex-wrap items-start justify-between gap-3">
                  <div class="min-w-0 space-y-0.5">
                    <div class="font-semibold">{{ p.name }}
                      <UBadge size="sm" :color="p.enabled ? 'success' : 'neutral'" variant="subtle" :label="p.enabled ? t('backups.enabled') : t('backups.paused')" />
                      <UBadge size="sm" color="neutral" variant="subtle" class="ml-1" :label="p.mode === 'incremental' ? t('backups.plan.incremental') : t('backups.plan.archive')" />
                    </div>
                    <div class="text-sm text-muted">{{ p.sources.map(sourceLabel).join(', ') }} → {{ p.targets.map(targetName).join(', ') }}</div>
                    <div class="text-xs text-muted">{{ t('backups.schedule') }}: {{ p.schedule ? `cron ${p.schedule.cron}` : t('backups.manual') }} · {{ t('backups.nextRun') }}: {{ fmtDate(p.nextRun) }} · {{ retentionText(p.retention) }}</div>
                    <div class="text-xs" :class="p.lastRun?.state === 'failed' ? 'text-error' : 'text-muted'">{{ t('backups.lastRun') }}: {{ p.lastRun ? `${fmtDate(p.lastRun.started)} – ${t(`backups.states.${p.lastRun.state}`)}${p.lastRun.message && p.lastRun.state === 'failed' ? ': ' + p.lastRun.message : ''}` : '–' }}</div>
                  </div>
                  <div class="flex flex-wrap gap-1">
                    <UButton size="xs" icon="i-lucide-play" :label="t('backups.runNow')" :loading="runningPlan === p.id" @click="runPlan(p)" />
                    <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-pencil" @click="editPlan(p)" />
                    <UButton size="xs" color="error" variant="ghost" icon="i-lucide-trash-2" @click="removePlan(p)" />
                  </div>
                </div>
                <pre v-if="planLog[p.id]?.length" class="mt-2 max-h-48 overflow-auto rounded bg-elevated p-2 text-xs whitespace-pre-wrap">{{ planLog[p.id]!.join('\n') }}</pre>
              </UCard>
            </div>
          </template>

          <!-- targets -->
          <template #targets>
            <div class="space-y-3">
              <div class="flex flex-wrap gap-2">
                <UButton size="sm" color="neutral" variant="soft" icon="i-lucide-key-round" :label="t('backups.importKit')" @click="kitInput?.click()" />
                <input ref="kitInput" type="file" accept="application/json,.json" class="hidden" @change="importKit">
              </div>
              <div v-if="!data.targets.length" class="text-sm text-muted">{{ t('backups.noTargets') }}</div>
              <UCard v-for="x in data.targets" :key="x.id">
                <div class="flex flex-wrap items-start justify-between gap-3">
                  <div class="min-w-0 space-y-0.5">
                    <div class="font-semibold">{{ x.name }} <UBadge size="sm" color="neutral" variant="subtle" :label="x.typeLabel" /> <UBadge v-if="x.auto" size="sm" color="neutral" variant="outline" class="ml-1" :label="t('backups.target.auto')" /></div>
                    <div class="font-mono text-xs text-muted break-all">{{ x.path }}<template v-if="x.options.host"> · {{ x.options.user ? x.options.user + '@' : '' }}{{ x.options.host }}</template><template v-if="x.options.endpoint"> · {{ x.options.endpoint }}</template></div>
                    <div class="text-xs text-muted">{{ x.direct ? t('backups.target.direct') : t('backups.target.viaPanel') }}<template v-if="x.state.usage"> · {{ t('backups.target.usage') }}: {{ fmtBytes(x.state.usage.bytes) }}</template></div>
                    <div v-if="x.state.lastTest" class="text-xs" :class="x.state.lastTest.ok ? 'text-muted' : 'text-error'">{{ t('backups.target.tested', { m: x.state.lastTest.message }) }} ({{ fmtDate(x.state.lastTest.at) }})</div>
                    <div v-if="x.state.lastCheck" class="text-xs" :class="x.state.lastCheck.ok ? 'text-muted' : 'text-error'">{{ t('backups.target.checked', { m: x.state.lastCheck.message }) }} ({{ fmtDate(x.state.lastCheck.at) }})</div>
                    <div v-if="x.state.hostKey" class="font-mono text-xs text-muted">{{ t('backups.target.hostKey') }}: {{ x.state.hostKey }}</div>
                  </div>
                  <div class="flex flex-wrap gap-1">
                    <UButton size="xs" color="neutral" variant="soft" :label="t('backups.target.test')" :loading="busyTarget === x.id + ':test'" @click="testTarget(x)" />
                    <UButton v-if="x.state.initialized" size="xs" color="neutral" variant="soft" :label="t('backups.target.check')" @click="checkTarget(x, false)" />
                    <UButton v-if="x.type === 'sftp'" size="xs" color="neutral" variant="ghost" :label="t('backups.target.resetHostKey')" @click="resetHostKey(x)" />
                    <UButton v-if="!x.auto" size="xs" color="neutral" variant="soft" icon="i-lucide-pencil" @click="editTarget(x)" />
                    <UButton size="xs" color="error" variant="ghost" icon="i-lucide-trash-2" @click="removeTarget(x)" />
                  </div>
                </div>
                <div v-if="x.keyPresent && !x.auto" class="mt-3 flex flex-wrap items-center gap-2 rounded border p-2 text-sm" :class="x.state.kitConfirmedAt ? 'border-default' : 'border-warning'">
                  <UIcon :name="x.state.kitConfirmedAt ? 'i-lucide-shield-check' : 'i-lucide-key-round'" :class="x.state.kitConfirmedAt ? 'text-success' : 'text-warning'" />
                  <span class="min-w-0 flex-1">{{ x.state.kitConfirmedAt ? t('backups.target.kitOk') : t('backups.target.kitHint') }}</span>
                  <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-download" :label="t('backups.target.kit')" @click="downloadKit(x)" />
                  <UButton v-if="!x.state.kitConfirmedAt" size="xs" color="warning" variant="soft" :label="t('backups.target.kitConfirm')" @click="confirmKit(x)" />
                </div>
              </UCard>
            </div>
          </template>

          <!-- safety backups -->
          <template #safety>
            <UCard>
              <template #header><div class="font-semibold">{{ t('backups.safety.title') }}</div></template>
              <div class="space-y-3">
                <div class="text-sm text-muted">{{ t('backups.safety.hint') }}</div>
                <USwitch v-model="safety.enabled" :label="t('backups.safety.enabled')" />
                <div class="grid gap-1 sm:grid-cols-2">
                  <UCheckbox v-for="k in safetyKeys" :key="k" v-model="safety.on[k]" :label="t(`backups.safety.on.${k}`)" :disabled="!safety.enabled" />
                </div>
                <div class="flex flex-wrap gap-3">
                  <UFormField :label="t('backups.safety.target')"><USelect v-model="safety.target" :items="safetyTargets" class="w-64" /></UFormField>
                  <UFormField :label="t('backups.safety.keepLast')"><UInput v-model.number="safety.keepLast" type="number" min="1" max="100" class="w-24" /></UFormField>
                  <UFormField :label="t('backups.safety.minInterval')"><UInput v-model.number="safety.minIntervalMinutes" type="number" min="0" max="1440" class="w-24" /></UFormField>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                  <UButton :label="t('common.save')" :loading="savingSafety" @click="saveSafety" />
                  <UButton color="neutral" variant="soft" icon="i-lucide-shield-plus" :label="t('backups.safety.seed')" :disabled="!safety.enabled" :loading="seeding" @click="seed" />
                </div>
                <div class="text-xs text-muted">{{ t('backups.safety.seedHint') }}</div>
                <pre v-if="seedLog.length" class="max-h-48 overflow-auto rounded bg-elevated p-2 text-xs whitespace-pre-wrap">{{ seedLog.join('\n') }}</pre>
              </div>
            </UCard>
          </template>

          <!-- history -->
          <template #runs>
            <BackupRuns :runs="data.runs" :targets="data.targets" :plans="data.plans" />
          </template>
        </UTabs>
      </div>
      <div v-else class="text-muted">{{ error || t('common.loading') }}</div>

      <BackupPlanEditor v-model:open="planOpen" :plan="planEditing" :overview="data" :default-excludes="types?.defaultExcludes || []" @saved="refresh" />
      <BackupTargetEditor v-model:open="targetOpen" :target="targetEditing" :types="types?.types || []" @saved="refresh" />
      <BackupRestoreDialog v-model:open="restoreOpen" :source="restoreSource" :label="restoreLabel" :targets="data?.targets || []" :safety-enabled="data?.safety?.enabled && data?.safety?.on?.restore" @restored="refresh" />
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
const { t, fmtDate, fmtBytes } = useT()
const { get, post, put, del, waitJob } = useApi()
const route = useRoute()
const { data, error, refresh } = useLoad<any>('/backups', 10000)
const types = ref<any>(null)
onMounted(async () => { types.value = await get('/backups/types').catch(() => null) })
const tab = ref(String(route.query.tab || 'overview'))
watch(tab, v => navigateTo({ query: { ...route.query, tab: v } }, { replace: true }))
const tabs = computed(() => [
  { label: t('backups.tabs.overview'), value: 'overview', slot: 'overview', icon: 'i-lucide-layout-list' },
  { label: t('backups.tabs.plans'), value: 'plans', slot: 'plans', icon: 'i-lucide-calendar-clock' },
  { label: t('backups.tabs.targets'), value: 'targets', slot: 'targets', icon: 'i-lucide-hard-drive' },
  { label: t('backups.tabs.safety'), value: 'safety', slot: 'safety', icon: 'i-lucide-shield' },
  { label: t('backups.tabs.runs'), value: 'runs', slot: 'runs', icon: 'i-lucide-history' }
])

const targetName = (id: string) => data.value?.targets.find((x: any) => x.id === id)?.name || id
function sourceLabel (s: string): string {
  if (s.startsWith('server:')) return data.value?.servers.find((x: any) => x.id === s.slice(7))?.name || s.slice(7)
  if (s.startsWith('template:')) return `${t('backups.sources.templates')}: ${s.slice(9)}`
  return s === 'templates' ? t('backups.sources.allTemplates') : s === 'craftdeck' ? t('backups.sources.craftdeck') : s === 'luckperms' ? t('backups.sources.luckperms') : s
}
function retentionText (r: any): string {
  const parts = (['last', 'hourly', 'daily', 'weekly', 'monthly', 'yearly'] as const).filter(k => r[k]).map(k => `${r[k]} ${t(`backups.plan.keep.${k}`)}`)
  return parts.length ? parts.join(' · ') : t('backups.plan.keepsAll')
}
/** Every source that has a plan or backups: its latest backup. */
const sourcesList = computed(() => {
  if (!data.value) return []
  const map = new Map<string, { source: string; label: string; latest: any; plans: string[] }>()
  for (const p of data.value.plans) for (const s of p.sources) {
    if (!map.has(s)) map.set(s, { source: s, label: sourceLabel(s), latest: null, plans: [] })
    map.get(s)!.plans.push(p.name)
  }
  for (const l of data.value.latest) {
    if (!l.source) continue
    if (!map.has(l.source)) map.set(l.source, { source: l.source, label: sourceLabel(l.source), latest: null, plans: [] })
    map.get(l.source)!.latest = l
  }
  return [...map.values()].sort((a, b) => a.label.localeCompare(b.label))
})

// plans
const planOpen = ref(false)
const planEditing = ref<any>(null)
function editPlan (p: any) { planEditing.value = p; planOpen.value = true }
const runningPlan = ref<string | null>(null)
const planLog = reactive<Record<string, string[]>>({})
async function runPlan (p: any) {
  runningPlan.value = p.id
  planLog[p.id] = []
  try { await waitJob(await post(`/backups/plans/${p.id}/run`, {}), lines => planLog[p.id]!.push(...lines)) } catch {} finally { runningPlan.value = null; refresh() }
}
async function removePlan (p: any) { if (!confirm(t('backups.deletePlanConfirm', { name: p.name }))) return; await del(`/backups/plans/${p.id}`).catch(() => {}); refresh() }

// targets
const targetOpen = ref(false)
const targetEditing = ref<any>(null)
function editTarget (x: any) { targetEditing.value = x; targetOpen.value = true }
const busyTarget = ref<string | null>(null)
async function testTarget (x: any) { busyTarget.value = x.id + ':test'; try { await post(`/backups/targets/${x.id}/test`) } catch {} finally { busyTarget.value = null; refresh() } }
async function checkTarget (x: any, readData: boolean) { try { await waitJob(await post(`/backups/targets/${x.id}/check`, { readData })) } catch {} refresh() }
async function resetHostKey (x: any) { await post(`/backups/targets/${x.id}/reset-host-key`).catch(() => {}); refresh() }
async function removeTarget (x: any) { if (!confirm(t('backups.deleteTargetConfirm', { name: x.name }))) return; await del(`/backups/targets/${x.id}`).catch(() => {}); refresh() }
async function downloadKit (x: any) {
  try {
    const kit = await get(`/backups/targets/${x.id}/kit`)
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([JSON.stringify(kit, null, 2)], { type: 'application/json' }))
    a.download = `craftdeck-recovery-kit-${x.id}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 5000)
  } catch {}
}
async function confirmKit (x: any) { await post(`/backups/targets/${x.id}/kit-confirmed`).catch(() => {}); refresh() }
const kitInput = ref<HTMLInputElement | null>(null)
async function importKit (e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0]
  ;(e.target as HTMLInputElement).value = ''
  if (!f) return
  try { await waitJob(await post('/backups/kit', JSON.parse(await f.text()))) } catch {} refresh()
}

// safety backups
const safetyKeys = ['restore', 'serverUpdate', 'pluginUpdate', 'pluginInstall', 'worldChange'] as const
const safety = reactive<any>({ enabled: true, target: 'safety', keepLast: 5, minIntervalMinutes: 10, on: {} })
watch(() => data.value?.safety, (s) => { if (s && !savingSafety.value) Object.assign(safety, JSON.parse(JSON.stringify(s))) }, { immediate: true })
const safetyTargets = computed(() => {
  const list = (data.value?.targets || []).map((x: any) => ({ label: x.name, value: x.id }))
  if (!list.some((x: any) => x.value === 'safety')) list.unshift({ label: t('backups.target.auto'), value: 'safety' })
  return list
})
const savingSafety = ref(false)
async function saveSafety () { savingSafety.value = true; try { await put('/backups/safety', safety) } catch {} finally { savingSafety.value = false; refresh() } }
const seeding = ref(false)
const seedLog = ref<string[]>([])
async function seed () { seeding.value = true; seedLog.value = []; try { await waitJob(await post('/backups/safety/seed', {}), l => seedLog.value.push(...l)) } catch {} finally { seeding.value = false; refresh() } }

// restore
const restoreOpen = ref(false)
const restoreSource = ref('')
const restoreLabel = ref('')
function openRestore (source: string, label: string) { restoreSource.value = source; restoreLabel.value = label; restoreOpen.value = true }
</script>
