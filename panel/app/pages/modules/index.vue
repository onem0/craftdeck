<template>
  <UDashboardPanel id="modules">
    <template #header>
      <UDashboardNavbar :title="t('modules.title')"><template #leading><UDashboardSidebarCollapse /></template></UDashboardNavbar>
    </template>
    <template #body>
      <div v-if="data && !data.length" class="text-muted">{{ t('modules.none') }}</div>
      <div v-else-if="data" class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        <UCard v-for="m in data" :key="m.id">
          <template #header>
            <div class="flex items-center justify-between gap-2">
              <NuxtLink :to="`/modules/${m.id}`" class="font-semibold hover:underline">{{ m.name }}</NuxtLink>
              <UBadge :color="m.online.length ? 'success' : 'neutral'" variant="subtle" :label="m.online.length ? `${m.online.length} online` : t('modules.offline')" />
            </div>
          </template>
          <div class="space-y-1 text-sm">
            <div class="text-muted"><code>{{ m.id }}</code> · {{ m.fields }} {{ t('modules.fields') }}</div>
            <div v-if="m.actions.length" class="text-muted">{{ t('modules.actions') }}: {{ m.actions.join(', ') }}</div>
            <div class="text-muted">{{ t('modules.runsOn') }}: {{ m.services.join(', ') || '–' }}</div>
          </div>
          <template #footer><UButton size="sm" variant="soft" icon="i-lucide-sliders-horizontal" :label="t('modules.settings')" :to="`/modules/${m.id}`" /></template>
        </UCard>
      </div>
      <div v-else class="text-muted">{{ error || t('common.loading') }}</div>
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
const { t } = useT()
const { data, error } = useLoad<any[]>('/modules', 10000)
</script>
