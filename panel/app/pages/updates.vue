<template>
  <UDashboardPanel id="updates">
    <template #header>
      <UDashboardNavbar :title="t('selfUpdate.title')">
        <template #leading><UDashboardSidebarCollapse /></template>
        <template #right>
          <UButton icon="i-lucide-search-check" :label="t('selfUpdate.checkNow')" :loading="checking" :disabled="busy || !s || s.config.channel === 'off'" @click="doCheck" />
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <div v-if="s" class="space-y-4">
        <UAlert v-if="!s.managed" color="warning" variant="subtle" icon="i-lucide-triangle-alert" :title="t('selfUpdate.notManaged')" :description="t('selfUpdate.notManagedHint')" />

        <!-- running update / restart -->
        <UCard v-if="phase !== 'idle'">
          <template #header>
            <div class="flex items-center gap-2 font-semibold">
              <UIcon :name="busy ? 'i-lucide-loader-circle' : phase === 'failed' ? 'i-lucide-circle-x' : 'i-lucide-circle-check'" :class="busy ? 'animate-spin' : phase === 'failed' ? 'text-error' : 'text-success'" />
              {{ phase === 'restarting' ? t('selfUpdate.restarting') : phase === 'running' ? t('selfUpdate.working') : phase === 'failed' ? t('selfUpdate.failed') : t('common.done') }}
            </div>
          </template>
          <div class="text-sm text-muted">{{ t('selfUpdate.servicesKeepRunning') }}</div>
          <pre class="mt-2 max-h-72 overflow-auto rounded bg-elevated p-3 text-xs">{{ log.join('\n') }}</pre>
          <div v-if="message" class="mt-2 text-sm" :class="phase === 'failed' ? 'text-error' : ''">{{ message }}</div>
        </UCard>

        <div class="grid gap-4 xl:grid-cols-2">
          <!-- installed -->
          <UCard>
            <template #header><div class="font-semibold">{{ t('selfUpdate.installed') }}</div></template>
            <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt class="text-muted">{{ t('selfUpdate.version') }}</dt><dd class="font-mono">{{ s.installed.id }}</dd>
              <dt class="text-muted">Commit</dt><dd class="font-mono">{{ s.installed.commit ? s.installed.commit.slice(0, 12) : '–' }}</dd>
              <dt class="text-muted">{{ t('selfUpdate.channel') }}</dt><dd>{{ channelLabel }}</dd>
              <dt class="text-muted">{{ t('selfUpdate.lastCheck') }}</dt><dd>{{ s.checkedAt ? fmt(s.checkedAt) : t('selfUpdate.never') }}</dd>
              <dt v-if="s.service" class="text-muted">{{ t('selfUpdate.service') }}</dt><dd v-if="s.service" class="font-mono">{{ s.service }}</dd>
            </dl>
            <UAlert v-if="s.error" class="mt-3" color="error" variant="subtle" icon="i-lucide-circle-alert" :title="t('selfUpdate.checkFailed')" :description="s.error" />
            <UAlert v-if="s.lastResult" class="mt-3" :color="s.lastResult.ok ? 'success' : 'error'" variant="subtle" :icon="s.lastResult.ok ? 'i-lucide-circle-check' : 'i-lucide-undo-2'"
                    :title="s.lastResult.ok ? t('selfUpdate.lastOk', { from: s.lastResult.from, to: s.lastResult.to }) : t('selfUpdate.lastFailed', { from: s.lastResult.from, to: s.lastResult.to })"
                    :description="(s.lastResult.ok ? '' : `${s.lastResult.error || ''}${s.lastResult.restoredDb ? ' · ' + t('selfUpdate.dbRestored') : ''} · `) + fmt(s.lastResult.at)" />
          </UCard>

          <!-- available -->
          <UCard>
            <template #header>
              <div class="flex items-center justify-between gap-2">
                <div class="font-semibold">{{ a ? t('selfUpdate.available', { v: a.id }) : t('selfUpdate.upToDate') }}</div>
                <UBadge v-if="a?.diverged" color="warning" variant="subtle" :label="t('selfUpdate.diverged')" />
              </div>
            </template>
            <div v-if="a" class="space-y-3">
              <div v-if="a.publishedAt" class="text-sm text-muted">{{ fmt(a.publishedAt) }}</div>
              <ul v-if="a.commits?.length" class="max-h-64 space-y-1 overflow-auto text-sm">
                <li v-for="c in a.commits" :key="c.sha" class="flex gap-2"><code class="text-muted">{{ c.short }}</code><span>{{ c.subject }}</span></li>
              </ul>
              <pre v-if="a.notes" class="max-h-64 overflow-auto whitespace-pre-wrap text-sm">{{ a.notes }}</pre>
              <div class="flex flex-wrap gap-2">
                <UButton icon="i-lucide-refresh-cw" :label="t('selfUpdate.applyRestart')" :disabled="busy || !s.managed" @click="apply()" />
                <UButton color="neutral" variant="soft" :label="t('selfUpdate.skip')" :disabled="busy" @click="skip(a.id)" />
              </div>
              <div class="text-xs text-muted">{{ t('selfUpdate.applyHint') }}</div>
            </div>
            <div v-else class="text-sm text-muted">{{ s.skipped ? t('selfUpdate.skippedHint', { v: s.skipped }) : s.config.channel === 'off' ? t('selfUpdate.off') : t('selfUpdate.nothing') }}</div>
          </UCard>
        </div>

        <!-- bridges -->
        <UCard>
          <template #header>
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="font-semibold">{{ t('selfUpdate.bridges') }}</div>
              <div class="flex flex-wrap gap-2">
                <UButton v-for="task in rollingTasks" :key="task" size="sm" color="neutral" variant="soft" icon="i-lucide-rotate-cw" :label="t('selfUpdate.rolling', { task })" :disabled="busy" @click="rolling(task)" />
              </div>
            </div>
          </template>
          <div class="text-sm text-muted">{{ t('selfUpdate.bridgesHint') }}</div>
          <div class="mt-3 overflow-x-auto">
            <table class="min-w-full text-sm">
              <thead><tr class="text-left text-muted"><th class="px-2 py-1 font-medium">{{ t('selfUpdate.service') }}</th><th class="px-2 py-1 font-medium">Task</th><th class="px-2 py-1 font-medium">{{ t('selfUpdate.state') }}</th><th class="px-2 py-1 font-medium">{{ t('selfUpdate.players') }}</th><th class="px-2 py-1 font-medium">Jar</th><th /></tr></thead>
              <tbody>
                <tr v-for="b in bridges" :key="b.service" class="border-t border-default">
                  <td class="px-2 py-1">{{ b.name }} <span class="text-muted">({{ b.service }})</span></td>
                  <td class="px-2 py-1">{{ b.task || '–' }}{{ b.dynamic ? ' · dynamic' : '' }}</td>
                  <td class="px-2 py-1"><UBadge :color="b.state === 'current' ? 'success' : b.state === 'outdated' ? 'warning' : 'neutral'" variant="subtle" :label="t(`selfUpdate.bridgeState.${b.state}`) + (b.onRestart ? ' · ' + t('selfUpdate.onRestartSet') : '')" /></td>
                  <td class="px-2 py-1">{{ b.running ? b.players : '–' }}</td>
                  <td class="px-2 py-1 font-mono text-xs">{{ b.jar || '–' }}</td>
                  <td class="px-2 py-1 text-right">
                    <div v-if="b.state !== 'current'" class="flex justify-end gap-1">
                      <UButton size="xs" :label="b.running ? t('selfUpdate.restartNow') : t('selfUpdate.swapNow')" :disabled="busy" @click="bridgeNow(b)" />
                      <UButton v-if="!b.dynamic && !b.onRestart" size="xs" color="neutral" variant="soft" :label="t('selfUpdate.onRestart')" @click="bridgeMode(b, 'on-restart')" />
                      <UButton v-if="b.onRestart" size="xs" color="neutral" variant="ghost" :label="t('common.cancel')" @click="bridgeMode(b, 'cancel')" />
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </UCard>

        <div class="grid gap-4 xl:grid-cols-2">
          <!-- versions -->
          <UCard>
            <template #header><div class="font-semibold">{{ t('selfUpdate.versions') }}</div></template>
            <table class="min-w-full text-sm">
              <tbody>
                <tr v-for="v in s.versions" :key="v.id" class="border-t border-default first:border-0">
                  <td class="px-2 py-1 font-mono">{{ v.id }}</td>
                  <td class="px-2 py-1 text-muted">{{ fmt(v.builtAt) }}</td>
                  <td class="px-2 py-1">
                    <UBadge v-if="v.current" color="success" variant="subtle" :label="t('selfUpdate.current')" />
                    <UBadge v-else-if="v.id === s.previous" color="neutral" variant="subtle" :label="t('selfUpdate.previous')" />
                    <UBadge v-else-if="v.failed" color="error" variant="subtle" :label="t('selfUpdate.failedVersion')" />
                  </td>
                  <td class="px-2 py-1 text-right">
                    <UButton v-if="!v.current" size="xs" color="neutral" variant="soft" icon="i-lucide-undo-2" :label="t('selfUpdate.rollbackTo')" :disabled="busy" @click="doRollback(v.id)" />
                  </td>
                </tr>
              </tbody>
            </table>
            <div v-if="!s.versions.length" class="text-sm text-muted">–</div>
          </UCard>

          <!-- settings -->
          <UCard>
            <template #header><div class="font-semibold">{{ t('selfUpdate.settings') }}</div></template>
            <div class="space-y-3">
              <UFormField :label="t('selfUpdate.channel')" :description="t(`selfUpdate.channelHint.${form.channel}`)">
                <USelect v-model="form.channel" :items="channels" class="w-56" />
              </UFormField>
              <UFormField v-if="form.channel === 'release' || form.channel === 'branch'" label="GitHub repository" :description="t('selfUpdate.repoHint', { r: s.installed.repo || '–' })">
                <UInput v-model="form.repo" placeholder="owner/name" class="w-full font-mono" />
              </UFormField>
              <UFormField v-if="form.channel === 'source'" :label="t('selfUpdate.sourceDir')"><UInput v-model="form.sourceDir" placeholder="/path/to/craftdeck" class="w-full font-mono" /></UFormField>
              <UFormField v-if="form.channel === 'source' || form.channel === 'branch'" :label="t('selfUpdate.branch')"><UInput v-model="form.branch" class="w-56 font-mono" /></UFormField>
              <UFormField :label="t('selfUpdate.interval')"><UInput v-model.number="form.intervalMinutes" type="number" :min="0" class="w-40" /></UFormField>
              <USwitch v-model="form.autoInstall" :label="t('selfUpdate.autoInstall')" :description="t('selfUpdate.autoInstallHint')" />
              <UFormField v-if="form.autoInstall" :label="t('selfUpdate.window')"><UInput v-model="form.window" placeholder="04:00-05:00" class="w-40 font-mono" /></UFormField>
              <USwitch v-if="form.channel === 'release'" v-model="form.prerelease" :label="t('selfUpdate.prerelease')" />
              <UFormField :label="t('selfUpdate.keep')"><UInput v-model.number="form.keep" type="number" :min="2" :max="20" class="w-28" /></UFormField>
              <UButton icon="i-lucide-save" :label="t('common.save')" @click="saveSettings" />
            </div>
          </UCard>
        </div>
      </div>
      <div v-else class="text-muted">{{ t('common.loading') }}</div>
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
const { t } = useT()
const { get, post, put, waitJob } = useApi()
const toast = useToast()
const { status: s, phase, log, message, refresh, check, apply, rollback, skip } = useUpdates()
const a = computed(() => s.value?.available)
const busy = computed(() => phase.value === 'running' || phase.value === 'restarting' || !!s.value?.busy)
const bridges = ref<any[]>([])
const checking = ref(false)
const form = reactive<any>({ channel: 'release', repo: '', sourceDir: '', branch: 'main', intervalMinutes: 360, autoInstall: false, window: '04:00-05:00', prerelease: false, keep: 3 })
const channels = computed(() => ['release', 'source', 'branch', 'off'].map(v => ({ label: t(`selfUpdate.channels.${v}`), value: v })))
const channelLabel = computed(() => {
  const c = s.value?.config
  if (!c) return ''
  return t(`selfUpdate.channels.${c.channel}`) + (c.channel === 'source' ? ` · ${c.sourceDir} @ ${c.branch}` : c.channel === 'branch' ? ` · ${c.repo || ''} @ ${c.branch}` : c.channel === 'release' && c.repo ? ` · ${c.repo}` : '')
})
const rollingTasks = computed(() => [...new Set(bridges.value.filter(b => b.dynamic && b.state !== 'current' && b.task).map(b => b.task))])
const fmt = (d: string) => new Date(d).toLocaleString()

watch(() => s.value?.config, (c) => {
  if (!c) return
  Object.assign(form, { channel: c.channel, repo: c.repo || '', sourceDir: c.sourceDir || '', branch: c.branch, intervalMinutes: c.intervalMinutes, autoInstall: c.autoInstall, window: c.window, prerelease: c.prerelease, keep: c.keep })
}, { immediate: true })

async function loadBridges () { try { bridges.value = await get('/updates/bridges') } catch {} }
onMounted(loadBridges)

async function doCheck () {
  checking.value = true
  try { await check() } catch {} finally { checking.value = false }
}
async function doRollback (v: string) {
  if (!confirm(t('selfUpdate.rollbackConfirm', { v }))) return
  await rollback(v)
}
async function saveSettings () {
  try {
    await put('/updates/settings', { ...form, repo: form.repo || '', sourceDir: form.channel === 'source' ? form.sourceDir : undefined })
    toast.add({ title: t('common.saved'), color: 'success' })
    await refresh()
  } catch {}
}
async function bridgeMode (b: any, mode: string) {
  try { await post(`/updates/bridges/${b.service}`, { mode }); await loadBridges() } catch {}
}
async function bridgeNow (b: any) {
  if (b.running && !confirm(t('selfUpdate.bridgeNowConfirm', { s: b.name, n: b.players }))) return
  try { const j = await post(`/updates/bridges/${b.service}`, { mode: 'now' }); await waitJob(j) } catch {}
  await loadBridges()
}
async function rolling (task: string) {
  if (!confirm(t('selfUpdate.rollingConfirm', { task }))) return
  try { const j = await post(`/updates/rolling/${task}`, {}); await waitJob(j) } catch {}
  await loadBridges()
}
</script>
