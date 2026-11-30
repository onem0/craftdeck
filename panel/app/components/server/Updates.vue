<template>
  <UCard>
    <div class="space-y-3">
      <div class="text-sm text-muted">{{ t('updates.hint') }}</div>
      <UButton color="neutral" variant="soft" icon="i-lucide-search" :label="t('updates.check')" :loading="loading" @click="check" />
      <UAlert v-if="info?.error" color="neutral" variant="subtle" icon="i-lucide-info" :description="info.error" />
      <div v-else-if="info">
        <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt class="text-muted">{{ t('common.version') }}</dt><dd>{{ info.project }} {{ info.version }}</dd>
          <dt class="text-muted">{{ t('updates.current') }}</dt><dd>{{ info.currentBuild ?? '–' }} <span v-if="info.unknownJar" class="text-warning">({{ t('updates.unknownJar') }})</span></dd>
          <dt class="text-muted">{{ t('updates.latest') }}</dt><dd>{{ info.latestBuild ?? '–' }} <span class="text-muted">{{ fmtDate(info.latestTime) }}</span></dd>
          <template v-if="info.hash"><dt class="text-muted">{{ info.hash.algo }}</dt><dd class="break-all text-xs"><code>{{ info.hash.value }}</code></dd></template>
          <dt class="text-muted">{{ t('updates.newer') }}</dt><dd>{{ (info.newerVersions || []).join(', ') || '–' }}</dd>
        </dl>
        <UButton v-if="info.updateAvailable || info.unknownJar" class="mt-3" icon="i-lucide-download" :label="`${t('updates.install')} (Build ${info.latestBuild})`" :loading="busy" @click="install" />
        <pre v-if="log.length" class="mt-3 rounded bg-elevated p-2 text-xs">{{ log.join('\n') }}</pre>
      </div>
    </div>
  </UCard>
</template>

<script setup lang="ts">
const props = defineProps<{ id: string }>()
const emit = defineEmits<{ changed: [] }>()
const { t, fmtDate } = useT()
const { get, post, waitJob } = useApi()
const info = ref<any>(null)
const loading = ref(false)
const busy = ref(false)
const log = ref<string[]>([])
async function check () { loading.value = true; try { info.value = await get(`/servers/${props.id}/update`) } catch {} finally { loading.value = false } }
async function install () {
  busy.value = true
  log.value = []
  try { await waitJob(await post(`/servers/${props.id}/update`, {}), l => log.value.push(...l)); await check(); emit('changed') } catch {} finally { busy.value = false }
}
</script>
