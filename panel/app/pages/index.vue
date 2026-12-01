<template>
  <UDashboardPanel id="dashboard">
    <template #header>
      <UDashboardNavbar :title="t('dashboard.title')">
        <template #leading><UDashboardSidebarCollapse /></template>
        <template #right><UButton icon="i-lucide-refresh-cw" color="neutral" variant="ghost" :loading="loading" @click="refresh" /></template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <UAlert v-if="setup && !setup.done && setup.proxy" class="mb-4" color="primary" variant="subtle" icon="i-lucide-rocket"
              :title="t('setup.finishTitle')" :description="setup.needsLobby ? t('setup.finishText') : t('setup.finishTextNoLobby')"
              :actions="[{ label: t('setup.open'), color: 'primary', variant: 'solid', onClick: openSetup }]" />
      <div v-if="data" class="grid gap-4 lg:grid-cols-3">
        <!-- network -->
        <UCard v-if="data.network" class="lg:col-span-3">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="flex flex-wrap gap-6">
              <div><div class="text-sm text-muted">{{ t('dashboard.services') }}</div><div class="text-xl font-semibold">{{ data.network.running }} / {{ data.network.services }}</div></div>
              <div><div class="text-sm text-muted">{{ t('common.players') }}</div><div class="text-xl font-semibold">{{ data.network.players }}</div></div>
              <div v-if="data.network.maintenance"><UBadge color="warning" variant="subtle" :label="t('cloud.maintenanceOn')" /></div>
            </div>
            <UButton to="/cloud" color="neutral" variant="soft" icon="i-lucide-cloud" :label="t('nav.cloud')" />
          </div>
        </UCard>
        <!-- servers -->
        <UCard v-for="s in data.servers" :key="s.id">
          <template #header>
            <div class="flex items-center justify-between gap-2">
              <NuxtLink :to="`/servers/${s.id}`" class="font-semibold hover:underline">{{ s.name }}</NuxtLink>
              <StatusBadge :running="s.running" :ready="s.ready" :reachable="s.reachable" />
            </div>
          </template>
          <dl class="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
            <dt class="text-muted">{{ t('common.players') }}</dt>
            <dd>{{ s.players ? s.players.length : '–' }}<span v-if="s.maxPlayers"> / {{ s.maxPlayers }}</span></dd>
            <template v-if="sw.paperFamily(s.type)">
              <dt class="text-muted">{{ t('dashboard.tps') }} / {{ t('dashboard.mspt') }}</dt>
              <dd>{{ s.tps ? s.tps[0] : '–' }} / {{ s.mspt ?? '–' }}</dd>
            </template>
            <dt class="text-muted">{{ t('dashboard.ram') }}</dt>
            <dd>{{ s.stats ? s.stats.rssMb + ' MB' : '–' }}</dd>
            <dt class="text-muted">{{ t('dashboard.cpu') }}</dt>
            <dd>{{ s.stats?.cpuPct ?? '–' }}<span v-if="s.stats?.cpuPct !== null && s.stats"> %</span></dd>
            <dt class="text-muted">{{ t('dashboard.uptime') }}</dt>
            <dd>{{ s.stats ? fmtDuration(s.stats.uptimeS) : '–' }}</dd>
            <dt class="text-muted">{{ t('common.version') }}</dt>
            <dd class="truncate">{{ s.version || '–' }}</dd>
          </dl>
          <div v-if="s.players?.length" class="mt-2 flex flex-wrap gap-1">
            <UBadge v-for="p in s.players" :key="p.name + (p.server || '')" color="neutral" variant="outline" size="sm" :label="s.type === 'velocity' ? `${p.name} @ ${p.server}` : p.name" />
          </div>
          <UBadge v-if="s.pendingRestart" class="mt-2" color="warning" variant="subtle" icon="i-lucide-triangle-alert" :label="t('server.pending')" />
          <template #footer><ServerActions :server="s" @done="refresh" /></template>
        </UCard>
        <!-- host -->
        <UCard class="lg:col-span-3">
          <template #header><div class="font-semibold">{{ t('dashboard.host') }} · {{ data.host.hostname }}</div></template>
          <div class="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
            <div><div class="text-xs text-muted">{{ t('dashboard.cpu') }}</div><div class="text-lg font-semibold">{{ data.host.cpuPct ?? '–' }} %</div><div class="text-xs text-muted">{{ t('dashboard.load') }} {{ data.host.load.join(' · ') }}</div></div>
            <div v-if="data.host.cpuTempC !== null"><div class="text-xs text-muted">{{ t('dashboard.temp') }}</div><div class="text-lg font-semibold" :class="(data.host.cpuTempC || 0) > 75 ? 'text-error' : ''">{{ data.host.cpuTempC ?? '–' }} °C</div></div>
            <div v-if="data.host.fanRpm"><div class="text-xs text-muted">{{ t('dashboard.fan') }}</div><div class="text-lg font-semibold">{{ data.host.fanRpm ?? '–' }} rpm</div></div>
            <div><div class="text-xs text-muted">{{ t('dashboard.memory') }}</div><div class="text-lg font-semibold">{{ Math.round((data.host.memory.totalMb - data.host.memory.availableMb) / 1024 * 10) / 10 }} / {{ Math.round(data.host.memory.totalMb / 1024) }} GB</div><UProgress :model-value="(data.host.memory.totalMb - data.host.memory.availableMb) / data.host.memory.totalMb * 100" size="xs" /></div>
            <div v-for="d in data.host.disks.slice(0, 1)" :key="d.path"><div class="text-xs text-muted">{{ t('dashboard.disk') }}</div><div class="text-lg font-semibold">{{ Math.round(d.totalGb - d.freeGb) }} / {{ Math.round(d.totalGb) }} GB</div><UProgress :model-value="(d.totalGb - d.freeGb) / d.totalGb * 100" size="xs" /></div>
            <div><div class="text-xs text-muted">{{ t('dashboard.uptime') }}</div><div class="text-lg font-semibold">{{ fmtDuration(data.host.uptimeS) }}</div></div>
          </div>
        </UCard>
      </div>
      <div v-else class="text-muted">{{ error || t('common.loading') }}</div>
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
const { setup, open: openSetup } = useSetup()
const { t, fmtDuration } = useT()
const sw = useSoftware()
const { data, error, loading, refresh } = useLoad<any>('/overview', 10000)
</script>
