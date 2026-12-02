<template>
  <UDashboardPanel :id="`server-${id}`">
    <template #header>
      <UDashboardNavbar :title="info?.name || id">
        <template #leading><UDashboardSidebarCollapse /></template>
        <template #right>
          <div class="flex items-center gap-2">
            <UBadge v-if="info && info.node && info.node !== 'local'" color="neutral" variant="subtle" icon="i-lucide-server" :label="`${t('cloud.node')} ${info.node}`" />
            <StatusBadge v-if="info" :running="info.running" :ready="info.ready" :reachable="info.reachable" />
            <ServerActions v-if="info" :server="info" :default-warn="info.stopWarningSeconds" @done="refresh" />
          </div>
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <UAlert v-if="info?.pendingRestart" class="mb-3" color="warning" variant="subtle" icon="i-lucide-triangle-alert" :title="t('server.pending')" />
      <UTabs v-if="info" v-model="tab" :items="tabs" class="w-full" :unmount-on-hide="true" variant="link" :ui="{ list: 'overflow-x-auto', trigger: 'shrink-0 grow-0', label: 'whitespace-nowrap' }">
        <template #overview><ServerOverview :info="info" @changed="refresh" /></template>
        <template #console><ServerConsole :id="id" :type="info.type" /></template>
        <template #players><ServerPlayers :info="info" @changed="refresh" /></template>
        <template #properties><ServerProperties :id="id" @changed="refresh" /></template>
        <template #files><FileBrowser :id="id" :file="route.query.path ? String(route.query.path) : undefined" /></template>
        <template #jvm><ServerJvm :info="info" @changed="refresh" /></template>
        <template #plugins><ServerPlugins :id="id" :type="info.type" @changed="refresh" /></template>
        <template #worlds><ServerWorlds :id="id" /></template>
        <template #updates><ServerUpdates :id="id" @changed="refresh" /></template>
        <template #backups><ServerBackups :id="id" :info="info" @changed="refresh" /></template>
        <template #web><ServerWeb :id="id" /></template>
        <template #logs><ServerLogs :id="id" /></template>
      </UTabs>
      <div v-else class="text-muted">{{ error || t('common.loading') }}</div>
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
const route = useRoute()
const id = computed(() => String(route.params.id))
const { t } = useT()
const sw = useSoftware()
const { data: info, error, refresh } = useLoad<any>(() => `/servers/${id.value}`, 5000)
const tab = ref(String(route.query.tab || 'overview'))
watch(tab, v => navigateTo({ query: { ...route.query, tab: v } }, { replace: true }))
const tabs = computed(() => {
  const all = ['overview', 'console', 'players', 'properties', 'files', 'jvm', 'plugins', 'worlds', 'updates', 'backups', 'web', 'logs']
  const s = sw.info(info.value?.type)
  const hide = [...(s.kind === 'proxy' ? ['properties', 'worlds'] : []), ...(s.addons ? [] : ['plugins'])]
  const label = (x: string) => x === 'plugins' && s.addons?.dir === 'mods' ? t('server.tabs.mods') : x === 'web' ? t('web.tab') : t(`server.tabs.${x}`)
  const icons: Record<string, string> = { overview: 'i-lucide-info', console: 'i-lucide-terminal', players: 'i-lucide-users', properties: 'i-lucide-sliders-horizontal', files: 'i-lucide-folder-open', jvm: 'i-lucide-cpu', plugins: 'i-lucide-puzzle', worlds: 'i-lucide-globe', updates: 'i-lucide-download', backups: 'i-lucide-archive', web: 'i-lucide-app-window', logs: 'i-lucide-file-text' }
  return all.filter(x => !hide.includes(x)).map(x => ({ label: label(x), value: x, slot: x, icon: icons[x] }))
})
</script>
