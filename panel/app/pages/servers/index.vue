<template>
  <UDashboardPanel id="servers">
    <template #header>
      <UDashboardNavbar :title="t('nav.servers')">
        <template #leading><UDashboardSidebarCollapse /></template>
        <template #right>
          <div class="flex gap-2">
            <UButton color="neutral" variant="soft" icon="i-lucide-folder-input" :label="t('server.register')" @click="regOpen = true" />
            <UButton to="/servers/new" icon="i-lucide-plus" :label="t('server.new')" />
          </div>
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <div class="grid gap-3">
        <UCard v-for="s in data || []" :key="s.id">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="min-w-0">
              <NuxtLink :to="`/servers/${s.id}`" class="font-semibold hover:underline">{{ s.name }}</NuxtLink>
              <div class="text-xs text-muted truncate">{{ s.id }} · {{ s.type }} · {{ s.role }} · {{ t('server.port') }} {{ s.port }} · {{ s.dir }}</div>
            </div>
            <div class="flex items-center gap-2">
              <UBadge v-if="s.autostart" color="info" variant="subtle" label="autostart" />
              <UBadge v-if="s.pendingRestart" color="warning" variant="subtle" :label="t('server.pending')" />
              <span class="text-sm text-muted">{{ s.players ? s.players.length : '–' }} {{ t('common.players') }}</span>
              <StatusBadge :running="s.running" :ready="s.ready" :reachable="s.reachable" />
              <ServerActions :server="s" @done="refresh" />
            </div>
          </div>
        </UCard>
      </div>
      <UModal v-model:open="regOpen" :title="t('server.register')" :description="t('server.registerHint')">
        <template #body>
          <div class="grid gap-3 sm:grid-cols-2">
            <UFormField label="ID"><UInput v-model="reg.id" placeholder="survival" /></UFormField>
            <UFormField :label="t('common.name')"><UInput v-model="reg.name" /></UFormField>
            <UFormField :label="t('server.type')"><USelect v-model="reg.type" :items="sw.items()" class="w-full" /></UFormField>
            <UFormField :label="t('server.role')"><USelect v-model="reg.role" :items="['server', 'main', 'lobby', 'proxy']" /></UFormField>
            <UFormField :label="t('server.dir')" class="sm:col-span-2"><UInput v-model="reg.dir" placeholder="/home/user/minecraft" class="w-full" /></UFormField>
            <UFormField :label="t('server.tmux')"><UInput v-model="reg.tmux" /></UFormField>
            <UFormField :label="t('server.port')"><UInput v-model.number="reg.port" type="number" /></UFormField>
            <UFormField label="velocity.toml name"><UInput v-model="reg.velocityName" /></UFormField>
          </div>
        </template>
        <template #footer>
          <div class="flex w-full justify-end gap-2">
            <UButton color="neutral" variant="ghost" :label="t('common.cancel')" @click="regOpen = false" />
            <UButton :label="t('server.register')" :disabled="!reg.id || !reg.dir" @click="register" />
          </div>
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
const { t } = useT()
const { data, refresh } = useLoad<any[]>('/servers', 5000)
const { post } = useApi()
const sw = useSoftware()
const regOpen = ref(false)
const reg = reactive({ id: '', name: '', type: 'paper', role: 'server', dir: '', tmux: '', port: undefined as number | undefined, velocityName: '' })
async function register () {
  try {
    await post('/servers/register', { ...reg, tmux: reg.tmux || undefined, velocityName: reg.velocityName || undefined })
    regOpen.value = false
    await refresh()
  } catch {}
}
</script>
