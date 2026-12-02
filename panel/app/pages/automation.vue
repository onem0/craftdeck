<template>
  <UDashboardPanel id="automation">
    <template #header>
      <UDashboardNavbar :title="t('auto.title')"><template #leading><UDashboardSidebarCollapse /></template>
        <template #right><UButton icon="i-lucide-plus" :label="t('auto.new')" @click="edit(null)" /></template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <div v-if="data" class="space-y-3">
        <div class="text-xs text-muted">{{ t('settings.timezone') }}: {{ data.timezone }}</div>
        <UCard v-for="r in data.rules" :key="r.id">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="min-w-0">
              <div class="font-semibold">{{ r.name }} <UBadge size="sm" :color="r.enabled ? 'success' : 'neutral'" variant="subtle" :label="r.enabled ? t('common.enabled') : t('common.disabled')" /></div>
              <div class="text-sm text-muted">{{ describeTrigger(r.trigger) }} → {{ r.actions.map(describeAction).join(', ') }}</div>
              <div class="text-xs text-muted">{{ t('auto.nextRun') }}: {{ r.lastRun && r.trigger.type !== 'cron' ? '–' : fmtDate(r.nextRun) }} · {{ t('auto.lastRun') }}: {{ fmtDate(r.lastRun) }}</div>
              <div v-if="r.lastResult" class="text-xs text-muted truncate">{{ t('auto.result') }}: {{ r.lastResult }}</div>
              <div v-if="r.missed" class="text-xs text-warning">{{ t('auto.missed', { d: fmtDate(r.missed) }) }}</div>
            </div>
            <div class="flex flex-wrap gap-1">
              <UButton size="xs" color="neutral" variant="soft" :label="r.enabled ? t('auto.disable') : t('auto.enable')" @click="toggle(r)" />
              <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-play" :label="t('auto.runNow')" @click="runNow(r)" />
              <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-pencil" @click="edit(r)" />
              <UButton size="xs" color="error" variant="ghost" icon="i-lucide-trash-2" @click="remove(r)" />
            </div>
          </div>
        </UCard>
      </div>
      <UModal v-model:open="open" :title="form.id ? t('common.edit') : t('auto.new')" :ui="{ content: 'max-w-2xl' }">
        <template #body>
          <div class="space-y-3">
            <UFormField :label="t('common.name')"><UInput v-model="form.name" class="w-full" /></UFormField>
            <UFormField :label="t('auto.trigger')"><USelect v-model="form.trigger.type" :items="[{ label: t('auto.at'), value: 'at' }, { label: t('auto.cron'), value: 'cron' }]" /></UFormField>
            <UFormField v-if="form.trigger.type === 'at'" :label="t('auto.at')"><UInput v-model="atLocal" type="datetime-local" step="1" /></UFormField>
            <UFormField v-if="form.trigger.type === 'cron'" label="cron" description="minute hour day month weekday, e.g. 0 4 * * *"><UInput v-model="form.trigger.cron" placeholder="0 4 * * *" class="font-mono" /></UFormField>
            <div class="font-medium">{{ t('auto.actions') }}</div>
            <div v-for="(a, i) in form.actions" :key="i" class="grid gap-2 rounded border border-default p-2 sm:grid-cols-[10rem_minmax(0,1fr)_auto]">
              <USelect v-model="a.type" :items="actionTypes" @update:model-value="() => resetAction(a)" />
              <div class="flex flex-wrap gap-2">
                <USelect v-if="['command', 'restart', 'start', 'stop'].includes(a.type)" v-model="a.server" :items="serverIds" class="w-36" />
                <template v-if="a.type === 'module'">
                  <USelect v-model="a.module" :items="(data.modules || []).map((m: any) => m.id)" class="w-40" :placeholder="t('auto.module')" />
                  <USelect v-model="a.action" :items="((data.modules || []).find((m: any) => m.id === a.module)?.actions) || []" class="w-40" :placeholder="t('auto.moduleAction')" />
                  <UInput v-model="a.paramsText" placeholder='{"key": "value"}' class="flex-1 font-mono" />
                </template>
                <UInput v-if="a.type === 'command'" v-model="a.command" placeholder="say Hello" class="flex-1 font-mono" />
                <UInput v-if="a.type === 'broadcast'" v-model="a.message" :placeholder="t('auto.message')" class="flex-1" />
                <UInput v-if="['restart', 'stop'].includes(a.type)" v-model.number="a.warnSeconds" type="number" :placeholder="t('auto.warnSeconds')" class="w-28" />
                <USelect v-if="a.type === 'backup'" v-model="a.plan" :items="plans.map((p: any) => ({ label: p.name, value: p.id }))" class="w-56" :placeholder="t('auto.plan')" />
              </div>
              <UButton color="error" variant="ghost" icon="i-lucide-x" @click="form.actions.splice(i, 1)" />
            </div>
            <UButton size="sm" color="neutral" variant="soft" icon="i-lucide-plus" :label="t('auto.addAction')" @click="form.actions.push({ type: 'command', server: serverIds[0], command: '' })" />
            <UCheckbox v-model="form.catchUp" :label="t('auto.catchUp')" />
            <USwitch v-model="form.enabled" :label="t('common.enabled')" />
          </div>
        </template>
        <template #footer>
          <div class="flex w-full justify-end gap-2">
            <UButton color="neutral" variant="ghost" :label="t('common.cancel')" @click="open = false" />
            <UButton :label="t('common.save')" :loading="busy" @click="save" />
          </div>
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
const { t, fmtDate } = useT()
const { get, post, put, del, waitJob } = useApi()
const { data, refresh } = useLoad<any>('/automation', 15000)
const servers = ref<any[]>([])
const plans = ref<any[]>([])
onMounted(async () => {
  servers.value = await get('/servers').catch(() => [])
  plans.value = (await get('/backups').catch(() => null))?.plans || []
})
const serverIds = computed(() => servers.value.map((s: any) => s.id))
const actionTypes = computed(() => ['command', 'broadcast', 'restart', 'start', 'stop', 'module', 'backup'].map(v => ({ label: t(`auto.types.${v}`), value: v })))
const open = ref(false)
const busy = ref(false)
const form = reactive<any>({ id: null, name: '', enabled: false, catchUp: true, trigger: { type: 'at', at: '', offset: '+3d', cron: '' }, actions: [] })
const atLocal = ref('')
function resetAction (a: any) {
  if (a.type === 'module') { a.module ??= data.value?.modules?.[0]?.id; a.paramsText ??= '' }
  if (['command', 'restart', 'start', 'stop'].includes(a.type)) a.server ??= serverIds.value[0]
  if (a.type === 'backup') a.plan ??= plans.value[0]?.id
}
function toLocalInput (iso: string) {
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}
function edit (r: any) {
  Object.assign(form, r
    ? { id: r.id, name: r.name, enabled: r.enabled, catchUp: r.catchUp, trigger: { type: r.trigger.type, at: r.trigger.at || '', offset: r.trigger.offset || '+3d', cron: r.trigger.cron || '' }, actions: r.actions.map((a: any) => ({ ...a, paramsText: a.params ? JSON.stringify(a.params) : '' })) }
    : { id: null, name: '', enabled: false, catchUp: true, trigger: { type: 'at', at: '', offset: '+3d', cron: '' }, actions: [{ type: 'broadcast', message: '' }] })
  atLocal.value = form.trigger.at ? toLocalInput(form.trigger.at) : toLocalInput(new Date(Date.now() + 3600_000).toISOString())
  open.value = true
}
function payload () {
  const tr = form.trigger.type === 'at' ? { type: 'at', at: new Date(atLocal.value).toISOString() }
    : { type: 'cron', cron: form.trigger.cron }
  const actions = form.actions.map((a: any) => {
    const { paramsText, ...rest } = a
    if (a.type === 'module') return { type: 'module', module: a.module, action: a.action, params: paramsText ? JSON.parse(paramsText) : {} }
    return rest
  })
  return { name: form.name, enabled: form.enabled, catchUp: form.catchUp, trigger: tr, actions }
}
async function save () {
  busy.value = true
  try {
    if (form.id) await put(`/automation/${form.id}`, payload())
    else await post('/automation', payload())
    open.value = false
    await refresh()
  } catch {} finally { busy.value = false }
}
async function toggle (r: any) { await post(`/automation/${r.id}/${r.enabled ? 'disable' : 'enable'}`).catch(() => {}); await refresh() }
async function runNow (r: any) { try { await waitJob(await post(`/automation/${r.id}/run`)); await refresh() } catch {} }
async function remove (r: any) { if (!confirm(t('auto.deleteConfirm', { name: r.name }))) return; await del(`/automation/${r.id}`).catch(() => {}); await refresh() }
function describeTrigger (tr: any) {
  if (tr.type === 'at') return fmtDate(tr.at)
  return `cron ${tr.cron}`
}
function describeAction (a: any) {
  switch (a.type) {
    case 'module': return `${a.module}: ${a.action}`
    case 'command': return `/${a.command} @${a.server}`
    case 'broadcast': return `"${a.message}"`
    case 'backup': return `${t('auto.types.backup')}: ${plans.value.find((p: any) => p.id === a.plan)?.name || a.plan}`
    default: return `${a.type} ${a.server}`
  }
}
</script>
