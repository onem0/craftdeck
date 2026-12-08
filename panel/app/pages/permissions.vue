<template>
  <UDashboardPanel id="permissions">
    <template #header>
      <UDashboardNavbar :title="t('perms.title')">
        <template #leading><UDashboardSidebarCollapse /></template>
        <template #right>
          <UBadge :color="st?.enabled ? 'success' : 'neutral'" variant="subtle" :label="st?.enabled ? t('perms.on') : t('perms.off')" />
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <div v-if="st" class="space-y-4">
        <UTabs v-model="tab" :items="tabs" class="w-full" />

        <!-- overview / setup -->
        <div v-if="tab === 'overview'" class="grid gap-4 xl:grid-cols-2">
          <UCard>
            <template #header><div class="font-semibold">{{ t('perms.settings') }}</div></template>
            <div class="space-y-3">
              <USwitch v-model="form.enabled" :label="t('perms.enable')" :description="t('perms.enableHint')" />
              <div class="grid gap-3 sm:grid-cols-2">
                <UFormField :label="t('perms.storageType')"><USelect v-model="form.storage.type" :items="['postgresql', 'mysql', 'mariadb']" class="w-full" /></UFormField>
                <UFormField :label="t('perms.address')"><UInput v-model="form.storage.address" placeholder="127.0.0.1:5432" class="w-full font-mono" /></UFormField>
                <UFormField :label="t('perms.database')"><UInput v-model="form.storage.database" class="w-full font-mono" /></UFormField>
                <UFormField :label="t('perms.username')"><UInput v-model="form.storage.username" class="w-full font-mono" /></UFormField>
                <UFormField :label="t('perms.credentialsFile')" :description="st.storage.credentialsExists ? t('perms.credentialsOk') : t('perms.credentialsMissing')"><UInput v-model="form.storage.credentialsFile" class="w-full font-mono" /></UFormField>
                <UFormField :label="t('perms.password')" :description="t('perms.passwordHint')"><UInput v-model="password" type="password" autocomplete="new-password" class="w-full" /></UFormField>
                <UFormField :label="t('perms.messaging')"><USelect v-model="form.messaging" :items="['pluginmsg', 'sql', 'none']" class="w-full" /></UFormField>
                <UFormField :label="t('perms.sync')"><UInput v-model.number="form.syncMinutes" type="number" class="w-full" /></UFormField>
              </div>
              <div class="flex flex-wrap gap-2">
                <UButton icon="i-lucide-save" :label="t('common.save')" :loading="saving" @click="save" />
                <UButton color="neutral" variant="soft" icon="i-lucide-database" :label="t('perms.container')" @click="container" />
              </div>
              <div class="text-xs text-muted">{{ t('perms.applyHint') }}</div>
            </div>
          </UCard>
          <UCard>
            <template #header>
              <div class="flex items-center justify-between gap-2">
                <div class="font-semibold">LuckPerms {{ st.luckperms.paper?.version || '' }}</div>
                <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-search-check" :label="t('perms.checkVersion')" @click="checkLatest" />
              </div>
            </template>
            <div v-if="latest" class="mb-3 text-sm">
              {{ t('perms.latest') }}: <b>{{ latest.paper.version }}</b>
              <UButton v-if="latest.paper.version !== st.luckperms.paper?.version" size="xs" class="ml-2" :label="t('perms.use', { v: latest.paper.version })" @click="useVersion(latest.paper.version)" />
            </div>
            <div class="overflow-x-auto">
              <table class="min-w-full text-sm">
                <thead><tr class="text-left text-muted"><th class="px-2 py-1">{{ t('perms.service') }}</th><th class="px-2 py-1">{{ t('perms.context') }}</th><th class="px-2 py-1">Jar</th><th class="px-2 py-1">{{ t('perms.live') }}</th></tr></thead>
                <tbody>
                  <tr v-for="s in st.services" :key="s.service" class="border-t border-default">
                    <td class="px-2 py-1">{{ s.name }}</td>
                    <td class="px-2 py-1 font-mono">{{ s.context }}</td>
                    <td class="px-2 py-1 font-mono text-xs">{{ s.jar || '–' }}<UBadge v-if="st.enabled && !s.current" class="ml-1" size="sm" color="warning" variant="subtle" :label="t('perms.nextStart')" /><UBadge v-if="st.enabled && !s.envSourced" class="ml-1" size="sm" color="error" variant="subtle" :label="t('perms.noEnv')" /></td>
                    <td class="px-2 py-1"><span v-if="s.luckperms" :class="s.contextOk === false ? 'text-error' : ''">{{ s.luckperms.version }} · server={{ s.luckperms.server }}</span><span v-else class="text-muted">–</span></td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div v-if="!st.proxy && st.enabled" class="mt-2 text-sm text-warning">{{ t('perms.noProxy') }}</div>
          </UCard>
        </div>

        <!-- groups -->
        <div v-if="tab === 'groups'" class="grid gap-4 xl:grid-cols-[18rem_1fr]">
          <UCard>
            <div class="mb-2 flex gap-2"><UInput v-model="newGroup" :placeholder="t('perms.newGroup')" class="flex-1" /><UButton icon="i-lucide-plus" :disabled="!newGroup" @click="change({ op: 'group.create', group: newGroup }, () => { selGroup = newGroup.toLowerCase(); newGroup = '' })" /></div>
            <ul class="space-y-1">
              <li v-for="g in ov?.groups || []" :key="g.name">
                <button class="w-full rounded px-2 py-1 text-left hover:bg-elevated" :class="selGroup === g.name ? 'bg-elevated font-semibold' : ''" @click="selGroup = g.name">
                  {{ g.name }} <span class="text-xs text-muted">· {{ g.weight }}{{ g.parents.length ? ' · ' + g.parents.join(', ') : '' }}</span>
                </button>
              </li>
            </ul>
          </UCard>
          <UCard v-if="group">
            <template #header>
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="font-semibold">{{ group.name }}</div>
                <UButton size="xs" color="error" variant="soft" icon="i-lucide-trash-2" :label="t('common.delete')" @click="deleteGroup(group.name)" />
              </div>
            </template>
            <div class="grid gap-3 md:grid-cols-3">
              <UFormField :label="t('perms.weight')"><div class="flex gap-1"><UInput v-model.number="gw" type="number" class="w-24" /><UButton size="sm" icon="i-lucide-check" @click="change({ op: 'group.weight', group: group.name, weight: gw })" /></div></UFormField>
              <UFormField :label="t('perms.prefix')"><div class="flex gap-1"><UInput v-model="gprefix" class="w-full font-mono" /><UButton size="sm" icon="i-lucide-check" @click="change({ op: 'group.prefix', group: group.name, value: gprefix, priority: 100 })" /></div></UFormField>
              <UFormField :label="t('perms.suffix')"><div class="flex gap-1"><UInput v-model="gsuffix" class="w-full font-mono" /><UButton size="sm" icon="i-lucide-check" @click="change({ op: 'group.suffix', group: group.name, value: gsuffix, priority: 100 })" /></div></UFormField>
            </div>
            <NodeEditor class="mt-4" :nodes="group.nodes" :groups="(ov?.groups || []).map((g: any) => g.name).filter((n: string) => n !== group.name)" holder="group" :name="group.name" @change="change" />
          </UCard>
        </div>

        <!-- users -->
        <div v-if="tab === 'users'" class="grid gap-4 xl:grid-cols-[18rem_1fr]">
          <UCard>
            <div class="mb-2 flex gap-2"><UInput v-model="userQuery" :placeholder="t('perms.playerName')" class="flex-1" @keyup.enter="selUser = userQuery" /><UButton icon="i-lucide-search" @click="selUser = userQuery" /></div>
            <ul class="space-y-1">
              <li v-for="u in users" :key="u.uuid">
                <button class="w-full rounded px-2 py-1 text-left hover:bg-elevated" :class="selUser === u.name ? 'bg-elevated font-semibold' : ''" @click="selUser = u.name || u.uuid">{{ u.name || u.uuid }} <span class="text-xs text-muted">· {{ u.groups.join(', ') }}</span></button>
              </li>
            </ul>
          </UCard>
          <UCard v-if="user">
            <template #header><div class="font-semibold">{{ user.name }} <span class="text-xs text-muted">{{ user.uuid }}</span> · {{ t('perms.primary') }}: {{ user.primaryGroup }}</div></template>
            <NodeEditor :nodes="user.nodes" :groups="(ov?.groups || []).map((g: any) => g.name)" holder="user" :name="user.uuid" @change="change" />
          </UCard>
        </div>

        <!-- who has what -->
        <UCard v-if="tab === 'who'">
          <div class="mb-3 flex gap-2"><UInput v-model="whoNode" placeholder="craftdeck.maintenance.bypass" class="w-96 font-mono" @keyup.enter="loadWho" /><UButton icon="i-lucide-search" :label="t('common.search')" @click="loadWho" /></div>
          <table v-if="who" class="min-w-full text-sm">
            <thead><tr class="text-left text-muted"><th class="px-2 py-1">{{ t('perms.type') }}</th><th class="px-2 py-1">{{ t('perms.name') }}</th><th class="px-2 py-1">{{ t('perms.value') }}</th><th class="px-2 py-1">{{ t('perms.contexts') }}</th><th class="px-2 py-1" /></tr></thead>
            <tbody><tr v-for="(h, i) in who" :key="i" class="border-t border-default"><td class="px-2 py-1">{{ h.type }}</td><td class="px-2 py-1">{{ h.name }}</td><td class="px-2 py-1">{{ h.value }}</td><td class="px-2 py-1 font-mono text-xs">{{ ctxText(h.contexts) }}</td><td class="px-2 py-1 text-xs text-muted">{{ h.inherited ? t('perms.inherited') : '' }}</td></tr></tbody>
          </table>
        </UCard>

        <!-- check -->
        <UCard v-if="tab === 'check'">
          <div class="mb-3 flex flex-wrap gap-2"><UInput v-model="chkUser" :placeholder="t('perms.playerName')" class="w-56" /><UInput v-model="chkNode" placeholder="some.permission" class="w-80 font-mono" /><UButton icon="i-lucide-shield-question" :label="t('perms.check')" :loading="checking" @click="runCheck" /></div>
          <div class="mb-2 text-sm text-muted">{{ t('perms.checkHint') }}</div>
          <table v-if="chk" class="min-w-full text-sm">
            <thead><tr class="text-left text-muted"><th class="px-2 py-1">{{ t('perms.service') }}</th><th class="px-2 py-1">{{ t('perms.context') }}</th><th class="px-2 py-1">{{ t('perms.result') }}</th></tr></thead>
            <tbody><tr v-for="r in chk" :key="r.service" class="border-t border-default"><td class="px-2 py-1">{{ r.service }}</td><td class="px-2 py-1 font-mono">{{ r.server }}</td><td class="px-2 py-1"><UBadge :color="r.result === 'true' ? 'success' : r.result === 'false' ? 'error' : 'neutral'" variant="subtle" :label="r.ok ? r.result : r.message" /></td></tr></tbody>
          </table>
        </UCard>

        <!-- tracks -->
        <UCard v-if="tab === 'tracks'">
          <div class="mb-3 flex gap-2"><UInput v-model="newTrack" :placeholder="t('perms.newTrack')" class="w-56" /><UButton icon="i-lucide-plus" :disabled="!newTrack" @click="change({ op: 'track.create', track: newTrack }, () => { newTrack = '' })" /></div>
          <div class="mb-3 text-sm text-muted">{{ t('perms.trackOrderHint') }}</div>
          <div class="max-w-2xl space-y-3">
            <div v-for="tr in ov?.tracks || []" :key="tr.name" class="rounded-lg border border-default">
              <div class="flex flex-wrap items-center gap-2 border-b border-default px-3 py-2">
                <span class="text-sm font-semibold">{{ tr.name }}</span>
                <div class="ml-auto flex items-center gap-2">
                  <USelect :model-value="''" :items="(ov?.groups || []).filter((g: any) => !tr.groups.includes(g.name)).map((g: any) => ({ label: g.name, value: g.name }))" :placeholder="t('perms.trackAppend')" size="sm" class="w-44" @update:model-value="(g: any) => change({ op: 'track.append', track: tr.name, group: g })" />
                  <UButton size="sm" color="error" variant="ghost" icon="i-lucide-trash-2" :title="t('common.delete')" :aria-label="t('common.delete')" @click="deleteTrack(tr.name)" />
                </div>
              </div>
              <!-- highest group on top: LuckPerms keeps a track from the lowest (position 1) to the highest -->
              <ul v-if="tr.groups.length" class="divide-y divide-default">
                <li v-for="(g, j) in [...tr.groups].reverse()" :key="g" class="flex items-center gap-2 px-3 py-1.5">
                  <span class="text-sm">{{ g }}</span>
                  <UBadge v-if="j === 0" size="sm" color="primary" variant="subtle" :label="t('perms.trackHighest')" />
                  <UBadge v-if="j === tr.groups.length - 1" size="sm" color="neutral" variant="subtle" :label="t('perms.trackLowest')" />
                  <div class="ml-auto flex">
                    <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-arrow-up" :disabled="j === 0" :title="t('perms.trackHigher', { g })" :aria-label="t('perms.trackHigher', { g })" @click="moveInTrack(tr.name, g, tr.groups.length - j + 1)" />
                    <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-arrow-down" :disabled="j === tr.groups.length - 1" :title="t('perms.trackLower', { g })" :aria-label="t('perms.trackLower', { g })" @click="moveInTrack(tr.name, g, tr.groups.length - j - 1)" />
                    <UButton size="xs" color="error" variant="ghost" icon="i-lucide-x" :title="t('perms.removeFromTrack', { g })" :aria-label="t('perms.removeFromTrack', { g })" @click="change({ op: 'track.remove', track: tr.name, group: g })" />
                  </div>
                </li>
              </ul>
              <div v-else class="px-3 py-2 text-sm text-muted">{{ t('perms.trackEmpty') }}</div>
            </div>
          </div>
        </UCard>
      </div>
      <div v-else class="text-muted">{{ t('common.loading') }}</div>
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
const { t } = useT()
const { get, put, post, waitJob } = useApi()
const toast = useToast()
const tab = ref('overview')
const tabs = computed(() => [
  { label: t('perms.overview'), value: 'overview', icon: 'i-lucide-settings-2' },
  { label: t('perms.groups'), value: 'groups', icon: 'i-lucide-users', disabled: !st.value?.proxy },
  { label: t('perms.users'), value: 'users', icon: 'i-lucide-user', disabled: !st.value?.proxy },
  { label: t('perms.who'), value: 'who', icon: 'i-lucide-list-checks', disabled: !st.value?.proxy },
  { label: t('perms.check'), value: 'check', icon: 'i-lucide-shield-question', disabled: !st.value?.proxy },
  { label: t('perms.tracks'), value: 'tracks', icon: 'i-lucide-git-commit-horizontal', disabled: !st.value?.proxy }
])
const st = ref<any>(null)
const form = reactive<any>({ enabled: false, storage: { type: 'postgresql', address: '', database: '', username: '', credentialsFile: '' }, messaging: 'pluginmsg', syncMinutes: 2 })
const password = ref('')
const saving = ref(false)
const latest = ref<any>(null)
async function load () {
  st.value = await get('/permissions')
  Object.assign(form, { enabled: st.value.enabled, messaging: st.value.messaging, syncMinutes: st.value.syncMinutes })
  Object.assign(form.storage, { type: st.value.storage.type, address: st.value.storage.address, database: st.value.storage.database, username: st.value.storage.username, credentialsFile: st.value.storage.credentialsFile })
  if (st.value.proxy) loadOverview()
}
onMounted(load)
async function save () {
  saving.value = true
  try { st.value = await put('/permissions/settings', { ...form, password: password.value || undefined }); password.value = ''; toast.add({ title: t('common.saved'), description: t('perms.applyHint'), color: 'success' }) } catch {} finally { saving.value = false }
}
async function container () {
  if (!confirm(t('perms.containerConfirm'))) return
  try { await waitJob(await post('/permissions/container', {})); await load() } catch {}
}
async function checkLatest () { try { latest.value = await get('/permissions/luckperms/latest') } catch {} }
async function useVersion (v: string) { try { st.value = await post('/permissions/luckperms', { version: v }); toast.add({ title: t('perms.applyHint'), color: 'success' }) } catch {} }

const ov = ref<any>(null)
async function loadOverview () { try { ov.value = await get('/permissions/overview') } catch {} }
const selGroup = ref('')
const group = ref<any>(null)
const newGroup = ref('')
const gw = ref(0)
const gprefix = ref('')
const gsuffix = ref('')
watch(selGroup, async (g) => {
  if (!g) { group.value = null; return }
  try {
    group.value = await get(`/permissions/groups/${encodeURIComponent(g)}`)
    gw.value = group.value.weight
    gprefix.value = group.value.nodes.find((n: any) => n.type === 'prefix')?.text || ''
    gsuffix.value = group.value.nodes.find((n: any) => n.type === 'suffix')?.text || ''
  } catch { group.value = null }
})
const users = ref<any[]>([])
const userQuery = ref('')
const selUser = ref('')
const user = ref<any>(null)
watch(tab, async (v) => { if (v === 'users' && !users.value.length) { try { users.value = await get('/permissions/users') } catch {} } })
watch(selUser, async (u) => { if (!u) { user.value = null; return } try { user.value = await get(`/permissions/users/${encodeURIComponent(u)}`) } catch { user.value = null } })
async function change (b: any, after?: () => void) {
  try {
    const r = await post('/permissions/apply', b)
    toast.add({ title: r.message || t('common.saved'), color: 'success' })
    after?.()
    await loadOverview()
    if (selGroup.value && b.op?.startsWith('group.') && b.op !== 'group.delete') group.value = await get(`/permissions/groups/${encodeURIComponent(selGroup.value)}`)
    if (selUser.value && b.op?.startsWith('user.')) user.value = await get(`/permissions/users/${encodeURIComponent(selUser.value)}`)
  } catch {
    // the reason is already shown (useApi); show what LuckPerms really has now – the view may have been out of date
    if (b.op?.startsWith('track.')) await loadOverview()
  }
}
const whoNode = ref('')
const who = ref<any[] | null>(null)
async function loadWho () { try { who.value = await get('/permissions/who', { node: whoNode.value }) } catch {} }
const chkUser = ref('')
const chkNode = ref('')
const chk = ref<any[] | null>(null)
const checking = ref(false)
async function runCheck () { checking.value = true; try { chk.value = await get('/permissions/check', { user: chkUser.value, node: chkNode.value }) } catch {} finally { checking.value = false } }
const newTrack = ref('')
// confirm() is called here and not in the template: the template resolves names on the component, not on window
function deleteGroup (g: string) { if (confirm(t('perms.deleteGroup', { g }))) change({ op: 'group.delete', group: g }, () => { selGroup.value = '' }) }
/** Puts a group of a track at a position (1 = lowest); the bridge moves it there (track.insert). */
function moveInTrack (tr: string, g: string, position: number) { change({ op: 'track.insert', track: tr, group: g, position }) }
function deleteTrack (tr: string) { if (confirm(t('perms.deleteTrack', { t: tr }))) change({ op: 'track.delete', track: tr }) }
const ctxText = (c: Record<string, string[]>) => Object.entries(c || {}).map(([k, v]) => `${k}=${v.join('|')}`).join(' ') || 'global'
</script>
