<template>
  <UDashboardPanel id="proxy">
    <template #header>
      <UDashboardNavbar :title="t('proxyPage.title')">
        <template #leading><UDashboardSidebarCollapse /></template>
        <template #right>
          <UButton icon="i-lucide-save" :label="t('common.save')" :disabled="!dirty" :loading="saving" @click="save" />
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <UAlert v-if="mod === null" color="warning" variant="subtle" icon="i-lucide-triangle-alert" :title="t('proxyPage.noBridge')" />
      <div v-else-if="mod" class="space-y-4">
        <UTabs v-model="tab" :items="tabs" class="w-full" />

        <!-- maintenance -->
        <div v-if="tab === 'maintenance'" class="grid gap-4 xl:grid-cols-2">
          <UCard>
            <template #header><div class="font-semibold">{{ t('proxyPage.maintenance') }}</div></template>
            <div class="space-y-3">
              <USwitch :model-value="cloudData?.maintenance" :label="t('proxyPage.networkMaintenance')" :description="t('proxyPage.networkMaintenanceHint')" @update:model-value="setNetworkMaintenance" />
              <div class="text-sm font-medium">{{ t('proxyPage.groupMaintenance') }}</div>
              <div class="flex flex-wrap gap-3">
                <USwitch v-for="g in cloudData?.groups || []" :key="g.name" :model-value="g.maintenance" :label="g.name" @update:model-value="(v: boolean) => setGroupMaintenance(g.name, v)" />
              </div>
              <UFormField :label="t('proxyPage.bypassPermission')"><UInput v-model="v['maintenance.bypass-permission']" class="w-full font-mono" /></UFormField>
              <UFormField :label="t('proxyPage.bypassPlayers')" :description="t('proxyPage.onePerLine')"><UTextarea :model-value="(v['maintenance.bypass-players'] || []).join('\n')" :rows="3" class="w-full font-mono" @update:model-value="(x: string) => v['maintenance.bypass-players'] = x.split('\n').map(s => s.trim()).filter(Boolean)" /></UFormField>
            </div>
          </UCard>
          <UCard>
            <template #header><div class="font-semibold">{{ t('proxyPage.maintenanceTexts') }}</div></template>
            <div class="space-y-3">
              <UFormField :label="t('proxyPage.kick')"><UTextarea v-model="v['maintenance.kick']" :rows="2" class="w-full font-mono" /></UFormField>
              <UFormField :label="t('proxyPage.denied')"><UInput v-model="v['maintenance.denied']" class="w-full font-mono" /></UFormField>
              <UFormField :label="t('proxyPage.motdLine1')"><UInput v-model="v['maintenance.motd-line1']" class="w-full font-mono" /></UFormField>
              <UFormField :label="t('proxyPage.motdLine2')"><UInput v-model="v['maintenance.motd-line2']" class="w-full font-mono" /></UFormField>
              <UFormField :label="t('proxyPage.versionText')" :description="t('proxyPage.versionTextMaint')"><UInput v-model="v['maintenance.version-text']" class="w-full font-mono" /></UFormField>
              <ServerListPreview :line1="v['maintenance.motd-line1']" :line2="v['maintenance.motd-line2']" :version="v['maintenance.version-text']" :values="sample" />
            </div>
          </UCard>
        </div>

        <!-- server list -->
        <div v-if="tab === 'motd'" class="grid gap-4 xl:grid-cols-2">
          <UCard>
            <template #header>
              <div class="flex items-center justify-between gap-2">
                <div class="font-semibold">{{ t('proxyPage.variants') }}</div>
                <USwitch v-model="v['motd.enabled']" :label="t('proxyPage.motdEnabled')" />
              </div>
            </template>
            <div class="space-y-4">
              <div v-for="(x, i) in variants" :key="i" class="space-y-2 rounded border border-default p-3">
                <div class="flex items-center justify-between"><b class="text-sm">#{{ i + 1 }}</b><UButton size="xs" color="error" variant="ghost" icon="i-lucide-trash-2" @click="variants.splice(i, 1); syncVariants()" /></div>
                <UInput v-model="x.line1" :placeholder="t('proxyPage.line1')" class="w-full font-mono" @update:model-value="syncVariants" />
                <UInput v-model="x.line2" :placeholder="t('proxyPage.line2')" class="w-full font-mono" @update:model-value="syncVariants" />
                <UInput v-model="x.if" :placeholder="t('proxyPage.condition')" class="w-full font-mono" @update:model-value="syncVariants" />
                <ServerListPreview :line1="x.line1" :line2="x.line2" :values="sample" />
              </div>
              <UButton size="sm" color="neutral" variant="soft" icon="i-lucide-plus" :label="t('proxyPage.addVariant')" @click="variants.push({ line1: '', line2: '', if: '' }); syncVariants()" />
              <div class="text-xs text-muted">{{ t('proxyPage.conditionHint') }}</div>
            </div>
          </UCard>
          <UCard>
            <template #header><div class="font-semibold">{{ t('proxyPage.listOptions') }}</div></template>
            <div class="space-y-3">
              <UFormField :label="t('proxyPage.mode')"><USelect v-model="v['motd.mode']" :items="[{ label: t('proxyPage.rotate'), value: 'rotate' }, { label: t('proxyPage.random'), value: 'random' }]" class="w-48" /></UFormField>
              <UFormField :label="t('proxyPage.rotateSeconds')"><UInput v-model.number="v['motd.rotate-seconds']" type="number" :min="1" class="w-28" /></UFormField>
              <UFormField :label="t('proxyPage.versionText')" :description="t('proxyPage.versionTextHint')"><UInput v-model="v['motd.version-text']" class="w-full font-mono" /></UFormField>
              <UFormField :label="t('proxyPage.maxPlayers')"><UInput v-model.number="v['motd.max-players']" type="number" :min="0" class="w-28" /></UFormField>
              <USwitch v-model="v['motd.hover']" :label="t('proxyPage.hover')" />
              <UFormField v-if="v['motd.hover']" :label="t('proxyPage.hoverLines')" :description="t('proxyPage.hoverLinesHint')"><UTextarea :model-value="(v['motd.hover-lines'] || []).join('\n')" :rows="3" class="w-full font-mono" @update:model-value="(x: string) => v['motd.hover-lines'] = x.split('\n').filter(Boolean)" /></UFormField>
            </div>
          </UCard>
        </div>

        <!-- tab list -->
        <div v-if="tab === 'tablist'" class="grid gap-4 xl:grid-cols-2">
          <UCard>
            <template #header>
              <div class="flex items-center justify-between gap-2">
                <div class="font-semibold">{{ t('proxyPage.tablist') }}</div>
                <USwitch v-model="v['tablist.enabled']" :label="t('proxyPage.tablistEnabled')" />
              </div>
            </template>
            <div class="space-y-3">
              <UFormField :label="t('proxyPage.headerFrames')" :description="t('proxyPage.framesHint')"><UTextarea :model-value="frames('tablist.header')" :rows="4" class="w-full font-mono" @update:model-value="(x: string) => setFrames('tablist.header', x)" /></UFormField>
              <UFormField :label="t('proxyPage.footerFrames')"><UTextarea :model-value="frames('tablist.footer')" :rows="4" class="w-full font-mono" @update:model-value="(x: string) => setFrames('tablist.footer', x)" /></UFormField>
              <UFormField :label="t('proxyPage.interval')"><UInput v-model.number="v['tablist.interval-ms']" type="number" :min="250" class="w-32" /></UFormField>
              <UFormField :label="t('proxyPage.perGroup')" :description="t('proxyPage.perGroupHint')"><UTextarea :model-value="JSON.stringify(v['tablist.groups'] || {}, null, 2)" :rows="5" class="w-full font-mono" @update:model-value="setGroups" /></UFormField>
            </div>
          </UCard>
          <UCard>
            <template #header><div class="font-semibold">{{ t('proxyPage.preview') }}</div></template>
            <div class="rounded bg-[#1d1d1d] p-4 text-center font-mono text-sm text-white">
              <div v-html="miniMessageToHtml(firstFrame('tablist.header'), sample)" />
              <div class="my-3 text-xs text-gray-400">Steve · Alex · …</div>
              <div v-html="miniMessageToHtml(firstFrame('tablist.footer'), sample)" />
            </div>
          </UCard>
        </div>

        <!-- placeholders -->
        <UCard v-if="tab === 'placeholders'">
          <div class="mb-2 text-sm text-muted">{{ t('proxyPage.placeholdersHint') }}</div>
          <div class="flex flex-wrap gap-2">
            <UBadge v-for="p in ph?.builtin || []" :key="p" variant="subtle" :label="`{${p}}`" />
          </div>
          <table v-if="ph && Object.keys(ph.network).length" class="mt-4 min-w-full text-sm">
            <thead><tr class="text-left text-muted"><th class="px-2 py-1">{{ t('proxyPage.fromPlugins') }}</th><th class="px-2 py-1">{{ t('proxyPage.currentValue') }}</th></tr></thead>
            <tbody><tr v-for="(val, k) in ph.network" :key="k" class="border-t border-default"><td class="px-2 py-1 font-mono">{{ '{' + k + '}' }}</td><td class="px-2 py-1">{{ val }}</td></tr></tbody>
          </table>
        </UCard>
      </div>
      <div v-else class="text-muted">{{ t('common.loading') }}</div>
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
const { t } = useT()
const { get, put } = useApi()
const toast = useToast()
const tab = ref('motd')
const tabs = computed(() => [
  { label: t('proxyPage.serverList'), value: 'motd', icon: 'i-lucide-list' },
  { label: t('proxyPage.tablist'), value: 'tablist', icon: 'i-lucide-table' },
  { label: t('proxyPage.maintenance'), value: 'maintenance', icon: 'i-lucide-construction' },
  { label: t('proxyPage.placeholders'), value: 'placeholders', icon: 'i-lucide-braces' }
])
const mod = ref<any>(undefined)
const stored = ref<Record<string, any>>({})
const v = reactive<Record<string, any>>({})
const variants = ref<any[]>([])
const cloudData = ref<any>(null)
const ph = ref<any>(null)
const saving = ref(false)
const original = ref('')
async function load () {
  try { mod.value = await get('/modules/bridge') } catch { mod.value = null; return }
  stored.value = mod.value.values?.network || {}
  for (const sec of mod.value.descriptor.schema.sections) for (const f of sec.fields) v[f.key] = f.key in stored.value ? stored.value[f.key] : f.default
  variants.value = (Array.isArray(v['motd.variants']) ? v['motd.variants'] : []).map((x: any) => ({ line1: x.line1 || '', line2: x.line2 || '', if: x.if || '' }))
  original.value = JSON.stringify(v)
  cloudData.value = await get('/cloud').catch(() => null)
  ph.value = await get('/proxy/placeholders').catch(() => null)
}
onMounted(load)
const dirty = computed(() => JSON.stringify(v) !== original.value)
function syncVariants () { v['motd.variants'] = variants.value.map(x => ({ line1: x.line1, line2: x.line2, ...(x.if ? { if: x.if } : {}) })) }
function frames (k: string) { const f = v[k]; return Array.isArray(f) ? f.join('\n---\n') : String(f || '') }
function setFrames (k: string, x: string) { v[k] = x.split(/\n---\n/).map(s => s.replace(/\n/g, '\\n')).filter(s => s.length) }
function firstFrame (k: string) { const f = v[k]; return Array.isArray(f) ? (f[0] || '') : String(f || '') }
function setGroups (x: string) { try { v['tablist.groups'] = JSON.parse(x || '{}') } catch {} }
const sample = computed<Record<string, string>>(() => ({
  online: String(cloudData.value?.services?.reduce((n: number, s: any) => n + (s.players || 0), 0) ?? 0), max: String(v['motd.max-players'] || 100),
  version: '26.3', player: 'Steve', server: 'lobby-1', group: 'lobby', ping: '24', group_online: '3', proxy: 'proxy', services: '3',
  ...(ph.value?.network || {})
}))
async function save () {
  saving.value = true
  try {
    // only keys that differ from the defaults are stored
    const values: Record<string, any> = {}
    for (const sec of mod.value.descriptor.schema.sections) {
      for (const f of sec.fields) {
        const same = JSON.stringify(v[f.key]) === JSON.stringify(f.default)
        if (same && f.key in stored.value) values[f.key] = null
        else if (!same && JSON.stringify(v[f.key]) !== JSON.stringify(stored.value[f.key])) values[f.key] = v[f.key]
      }
    }
    await put('/modules/bridge/settings', { scope: 'network', scopeId: '', values })
    toast.add({ title: t('modules.saved'), color: 'success' })
    await load()
  } catch {} finally { saving.value = false }
}
async function setNetworkMaintenance (on: boolean) {
  try { await put('/cloud/maintenance', { enabled: on }); cloudData.value = await get('/cloud') } catch {}
}
async function setGroupMaintenance (g: string, on: boolean) {
  try { await put(`/cloud/groups/${g}`, { maintenance: on }); cloudData.value = await get('/cloud') } catch {}
}
</script>
