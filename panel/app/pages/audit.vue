<template>
  <UDashboardPanel id="audit">
    <template #header>
      <UDashboardNavbar :title="t('audit.title')"><template #leading><UDashboardSidebarCollapse /></template>
        <template #right><UInput v-model="q" icon="i-lucide-search" :placeholder="t('audit.search')" class="w-56" @keydown.enter="reload" /></template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <div class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead><tr class="text-left text-muted"><th class="py-1 pr-3">{{ t('audit.when') }}</th><th class="pr-3">{{ t('audit.who') }}</th><th class="pr-3">{{ t('audit.action') }}</th><th class="pr-3">{{ t('audit.target') }}</th><th>{{ t('common.details') }}</th></tr></thead>
          <tbody>
            <tr v-for="r in rows" :key="r.id" class="border-t border-default align-top">
              <td class="py-1 pr-3 whitespace-nowrap">{{ fmtDate(r.ts) }}</td>
              <td class="pr-3 whitespace-nowrap"><UBadge size="sm" color="neutral" variant="outline" :label="r.source" /> {{ r.actor }}</td>
              <td class="pr-3 whitespace-nowrap" :class="r.ok ? '' : 'text-error'">{{ r.action }}</td>
              <td class="pr-3">{{ r.target || '' }}</td>
              <td class="max-w-md truncate text-xs text-muted" :title="r.details || r.message || ''">{{ r.message || r.details }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <UButton v-if="rows.length && more" class="mt-3" color="neutral" variant="soft" :label="t('audit.more')" @click="loadMore" />
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
const { t, fmtDate } = useT()
const { get } = useApi()
const rows = ref<any[]>([])
const q = ref('')
const more = ref(true)
async function reload () { rows.value = await get('/audit', { limit: 100, q: q.value || undefined }); more.value = rows.value.length === 100 }
async function loadMore () {
  const r = await get<any[]>('/audit', { limit: 100, before: rows.value.at(-1)?.id, q: q.value || undefined })
  rows.value.push(...r)
  more.value = r.length === 100
}
onMounted(reload)
</script>
