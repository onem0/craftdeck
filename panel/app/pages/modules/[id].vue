<template>
  <UDashboardPanel id="module">
    <template #header>
      <UDashboardNavbar :title="data?.descriptor?.name || String(route.params.id)">
        <template #leading><UDashboardSidebarCollapse /></template>
        <template #right>
          <UBadge v-if="data" :color="data.online.length ? 'success' : 'neutral'" variant="subtle" :label="data.online.length ? data.online.join(', ') : t('modules.offline')" />
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <div v-if="data" class="space-y-4">
        <div v-if="data.providers?.length" class="text-sm text-muted">{{ t('modules.providers') }}: {{ data.providers.join(', ') }}</div>
        <UAlert v-for="p in data.refused || []" :key="p" color="warning" variant="subtle" icon="i-lucide-shield-alert" :description="t('modules.refused', { p })"
                :actions="[{ label: t('modules.allow'), color: 'warning', variant: 'outline', onClick: () => allow(p) }]" />
        <UTabs v-model="tab" :items="tabs" class="w-full" />

        <!-- settings per scope -->
        <div v-if="tab === 'settings'" class="space-y-4">
          <div class="flex flex-wrap items-end gap-2">
            <UFormField :label="t('modules.scope')">
              <USelect v-model="scope" :items="scopeItems" class="w-64" />
            </UFormField>
            <UButton icon="i-lucide-save" :label="t('common.save')" :loading="busy" :disabled="!dirty" @click="save" />
          </div>
          <UCard v-for="sec in data.descriptor.schema.sections" :key="sec.id">
            <template #header>
              <div class="font-semibold">{{ sec.label?.en || sec.id }}</div>
              <div v-if="sec.description?.en" class="text-sm text-muted">{{ sec.description.en }}</div>
            </template>
            <div class="grid gap-3 lg:grid-cols-2">
              <SchemaField v-for="f in sec.fields" :key="f.key" :field="f" :value="effective(f)" :inherited="!(f.key in edits) && !(f.key in stored)" resettable
                           @update:value="(v: any) => { edits[f.key] = v }" @reset="reset(f.key)" />
            </div>
          </UCard>
        </div>

        <!-- actions -->
        <div v-if="tab === 'actions'" class="grid gap-4 lg:grid-cols-2">
          <UCard v-for="a in data.descriptor.actions" :key="a.id">
            <template #header><div class="font-semibold">{{ a.label }}</div></template>
            <div class="space-y-2">
              <template v-for="sec in a.params.sections" :key="sec.id">
                <SchemaField v-for="f in sec.fields" :key="f.key" :field="f" :value="params[a.id]?.[f.key] ?? f.default" @update:value="(v: any) => { (params[a.id] ||= {})[f.key] = v }" />
              </template>
              <UFormField :label="t('modules.onService')">
                <USelect :model-value="target[a.id] || '*'" :items="[{ label: t('modules.allServices'), value: '*' }, ...data.online.map((s: string) => ({ label: s, value: s }))]" class="w-56" @update:model-value="(v: any) => { target[a.id] = v === '*' ? '' : v }" />
              </UFormField>
            </div>
            <template #footer>
              <UButton icon="i-lucide-play" :label="t('modules.run')" :disabled="!data.online.length" :loading="running === a.id" @click="run(a)" />
              <div v-for="r in results[a.id] || []" :key="r.service" class="mt-2 text-sm" :class="r.ok ? 'text-success' : 'text-error'">{{ r.service }}: {{ r.message }}</div>
            </template>
          </UCard>
        </div>

        <!-- status -->
        <div v-if="tab === 'status'" class="space-y-4">
          <div v-if="!Object.keys(data.status).length" class="text-muted">–</div>
          <UCard v-for="(st, svc) in data.status" :key="svc">
            <template #header><div class="font-semibold">{{ svc }}</div></template>
            <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <template v-for="(v, k) in st.values" :key="k">
                <dt class="text-muted">{{ k }}</dt><dd class="break-all">{{ typeof v === 'object' ? JSON.stringify(v) : v }}</dd>
              </template>
            </dl>
            <div v-for="tb in st.tables" :key="tb.title" class="mt-4">
              <div class="mb-1 font-medium">{{ tb.title }}</div>
              <div class="overflow-x-auto">
                <table class="min-w-full text-sm">
                  <thead><tr><th v-for="c in tb.columns" :key="c" class="border-b border-default px-2 py-1 text-left font-medium text-muted">{{ c }}</th></tr></thead>
                  <tbody><tr v-for="(row, i) in tb.rows" :key="i"><td v-for="(cell, j) in row" :key="j" class="border-b border-default px-2 py-1">{{ cell }}</td></tr></tbody>
                </table>
              </div>
            </div>
          </UCard>
        </div>
      </div>
      <div v-else class="text-muted">{{ error || t('common.loading') }}</div>
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
const route = useRoute()
const { t } = useT()
const { get, put, post } = useApi()
const toast = useToast()
const id = computed(() => String(route.params.id))
const { data, error, refresh } = useLoad<any>(() => `/modules/${id.value}`, 0)
const cloud = ref<any>(null)
onMounted(async () => { cloud.value = await get('/cloud').catch(() => null) })
const tab = ref('settings')
const tabs = computed(() => [
  { label: t('modules.settings'), value: 'settings', icon: 'i-lucide-sliders-horizontal' },
  { label: t('modules.actions'), value: 'actions', icon: 'i-lucide-play', disabled: !data.value?.descriptor?.actions?.length },
  { label: t('modules.status'), value: 'status', icon: 'i-lucide-activity' }
])
const scope = ref('network')
const scopeItems = computed(() => {
  const c = cloud.value
  const items = [{ label: t('modules.scopes.network'), value: 'network' }]
  for (const g of c?.groups || []) items.push({ label: `${t('modules.scopes.group')}: ${g.name}`, value: `group:${g.name}` })
  for (const tk of c?.tasks || []) items.push({ label: `${t('modules.scopes.task')}: ${tk.name}`, value: `task:${tk.name}` })
  for (const s of data.value?.services || []) items.push({ label: `${t('modules.scopes.service')}: ${s}`, value: `service:${s}` })
  return items
})
const edits = reactive<Record<string, any>>({})
const removed = reactive<Set<string>>(new Set())
const stored = computed<Record<string, any>>(() => {
  const all = data.value?.values || {}
  const own = { ...(all[scope.value] || {}) }
  for (const k of removed) delete own[k]
  return own
})
/** Value shown: edited, stored at this scope, or inherited from the wider scopes / the default. */
function inheritedValue (key: string, def: any) {
  const all = data.value?.values || {}
  const [kind, name] = scope.value.split(':')
  const chain: string[] = ['network']
  if (kind === 'service') {
    const svc = (cloud.value?.services || []).find((s: any) => s.id === name)
    const task = (cloud.value?.tasks || []).find((x: any) => x.name === svc?.task)
    for (const g of [...(task?.groups || [])].reverse()) chain.push(`group:${g}`)
    if (task) chain.push(`task:${task.name}`)
  } else if (kind === 'task') {
    const task = (cloud.value?.tasks || []).find((x: any) => x.name === name)
    for (const g of [...(task?.groups || [])].reverse()) chain.push(`group:${g}`)
  }
  let v = def
  for (const sc of chain) if (sc !== scope.value && all[sc] && key in all[sc]) v = all[sc][key]
  return v
}
function effective (f: any) {
  if (f.key in edits) return edits[f.key]
  if (f.key in stored.value) return stored.value[f.key]
  return inheritedValue(f.key, f.default)
}
function reset (key: string) { delete edits[key]; removed.add(key) }
const dirty = computed(() => Object.keys(edits).length > 0 || removed.size > 0)
watch(scope, () => { for (const k of Object.keys(edits)) delete edits[k]; removed.clear() })
const busy = ref(false)
async function save () {
  busy.value = true
  try {
    const [kind, name] = scope.value.split(':')
    const values: Record<string, any> = { ...edits }
    for (const k of removed) if (!(k in edits)) values[k] = null
    await put(`/modules/${id.value}/settings`, { scope: kind, scopeId: name || '', values })
    toast.add({ title: t('modules.saved'), color: 'success' })
    for (const k of Object.keys(edits)) delete edits[k]
    removed.clear()
    await refresh()
  } catch {} finally { busy.value = false }
}
const params = reactive<Record<string, Record<string, any>>>({})
const target = reactive<Record<string, string>>({})
const results = reactive<Record<string, any[]>>({})
const running = ref('')
async function run (a: any) {
  running.value = a.id
  try { results[a.id] = await post(`/modules/${id.value}/actions/${a.id}`, { params: params[a.id] || {}, service: target[a.id] || undefined }) } catch {} finally { running.value = '' }
}
async function allow (p: string) {
  try {
    await put(`/modules/${id.value}/providers`, { providers: [...(data.value?.providers || []), p] })
    toast.add({ title: t('modules.saved'), color: 'success' })
    await refresh()
  } catch {}
}
const statusTimer = setInterval(async () => { if (tab.value === 'status' && data.value) { try { data.value.status = await get(`/modules/${id.value}/status`) } catch {} } }, 5000)
onBeforeUnmount(() => clearInterval(statusTimer))
</script>
