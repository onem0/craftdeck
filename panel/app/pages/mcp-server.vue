<template>
  <UDashboardPanel id="mcp">
    <template #header>
      <UDashboardNavbar :title="t('mcp.title')">
        <template #leading><UDashboardSidebarCollapse /></template>
        <template #right>
          <UBadge v-if="data" :color="data.enabled ? 'success' : 'neutral'" variant="subtle" :label="data.enabled ? t('mcp.on') : t('mcp.off')" />
          <UButton v-if="data" icon="i-lucide-plus" :label="t('mcp.newToken')" @click="edit(null)" />
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <div v-if="data" class="space-y-4">
        <UCard>
          <div class="space-y-3">
            <USwitch :model-value="data.enabled" :label="t('mcp.enable')" :description="t('mcp.enableHint')" @update:model-value="setEnabled" />
            <UAlert v-if="!data.enabled" color="neutral" variant="subtle" icon="i-lucide-power-off" :title="t('mcp.offHint')" />
            <div>
              <div class="text-sm font-medium">{{ t('mcp.endpoints') }}</div>
              <div class="mt-1 flex flex-wrap gap-2">
                <UButton v-for="u in data.endpoints" :key="u" size="xs" color="neutral" variant="soft" trailing-icon="i-lucide-copy" class="font-mono" :label="u" @click="copy(u)" />
              </div>
              <div class="mt-1 text-xs text-muted">{{ t('mcp.endpointHint') }} {{ t('mcp.deniedHint') }}</div>
            </div>
          </div>
        </UCard>

        <UCard>
          <template #header><div class="font-semibold">{{ t('mcp.tokens') }}</div></template>
          <div v-if="!data.tokens.length" class="text-sm text-muted">{{ t('mcp.noTokens') }}</div>
          <div v-for="tk in data.tokens" :key="tk.id" class="flex flex-wrap items-start justify-between gap-3 border-t border-default py-3 first:border-t-0 first:pt-0">
            <div class="min-w-0 space-y-1">
              <div class="flex flex-wrap items-center gap-2">
                <span class="font-semibold">{{ tk.name }}</span>
                <code class="text-xs text-muted">{{ tk.prefix }}…</code>
                <UBadge v-if="tk.expired" size="sm" color="error" variant="subtle" :label="t('mcp.expired')" />
                <UBadge v-else size="sm" :color="tk.enabled ? 'success' : 'neutral'" variant="subtle" :label="tk.enabled ? t('common.enabled') : t('common.disabled')" />
              </div>
              <div class="flex flex-wrap gap-1">
                <UBadge v-for="p in Object.keys(tk.permissions)" :key="p" size="sm" :color="riskColor(permById[p]?.risk)" variant="outline" :label="permLabel(p, tk.permissions[p])" :title="permTitle(p, tk.permissions[p])" />
                <span v-if="!Object.keys(tk.permissions).length" class="text-xs text-muted">{{ t('mcp.noPermissions') }}</span>
              </div>
              <div class="text-xs text-muted">
                {{ tk.tools.length }} {{ t('mcp.tools') }} · {{ t('mcp.lastUsed') }}: {{ fmtDate(tk.lastUsed) + (tk.lastIp ? ` ${t('mcp.from')} ${tk.lastIp}` : '') }}
                · {{ t('mcp.expires') }}: {{ tk.expires ? fmtDate(tk.expires) : t('mcp.never') }}
              </div>
            </div>
            <div class="flex flex-wrap gap-1">
              <UButton size="xs" color="neutral" variant="soft" :label="tk.enabled ? t('mcp.disable') : t('mcp.enableToken')" @click="toggle(tk)" />
              <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-pencil" :label="t('common.edit')" @click="edit(tk)" />
              <UButton size="xs" color="warning" variant="soft" icon="i-lucide-refresh-ccw" :label="t('mcp.regenerate')" @click="regenerate(tk)" />
              <UButton size="xs" color="error" variant="ghost" icon="i-lucide-trash-2" :aria-label="t('mcp.delete')" @click="remove(tk)" />
            </div>
          </div>
        </UCard>
      </div>
      <div v-else class="text-muted">{{ t('common.loading') }}</div>

      <!-- token editor -->
      <UModal v-model:open="open" :title="form.id ? t('mcp.edit') : t('mcp.newToken')" :ui="{ content: 'max-w-4xl' }">
        <template #body>
          <div v-if="data" class="space-y-4">
            <div class="grid gap-3 sm:grid-cols-[1fr_16rem]">
              <UFormField :label="t('mcp.name')"><UInput v-model="form.name" class="w-full" placeholder="Discord bot" maxlength="40" /></UFormField>
              <UFormField :label="t('mcp.expires')" :hint="t('mcp.expiresHint')"><UInput v-model="form.expires" type="datetime-local" class="w-full" /></UFormField>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <USwitch v-model="form.enabled" :label="t('mcp.enabled')" class="mr-4" />
              <span class="text-sm text-muted">{{ t('mcp.presets') }}:</span>
              <UButton v-for="p in presets" :key="p.key" size="xs" color="neutral" variant="soft" :label="p.label" @click="applyPreset(p.ids)" />
            </div>

            <div v-for="g in data.catalog.groups" :key="g.id" class="rounded-md border border-default">
              <div class="flex items-center justify-between gap-2 border-b border-default bg-elevated/40 px-3 py-2">
                <div class="font-medium">{{ g.label }}</div>
                <UCheckbox :model-value="groupState(g.id)" :label="t('mcp.groupAll')" @update:model-value="(v: any) => setGroup(g.id, !!v)" />
              </div>
              <div class="divide-y divide-default">
                <div v-for="p in permsOf(g.id)" :key="p.id" class="space-y-2 px-3 py-2">
                  <div class="flex items-start gap-2">
                    <UCheckbox v-model="form.perms[p.id].on" class="mt-0.5" />
                    <div class="min-w-0 flex-1 cursor-pointer" @click="form.perms[p.id].on = !form.perms[p.id].on">
                      <div class="flex flex-wrap items-center gap-2">
                        <span class="text-sm font-medium">{{ p.label }}</span>
                        <UBadge size="sm" :color="riskColor(p.risk)" variant="subtle" :label="t(`mcp.risk.${p.risk}`)" />
                        <code class="text-xs text-muted">{{ p.id }}</code>
                      </div>
                      <div class="text-xs text-muted">{{ p.description }}</div>
                      <div class="text-xs text-dimmed font-mono">{{ p.tools.map((x: any) => x.name).join(', ') }}</div>
                    </div>
                  </div>
                  <!-- modules: the same list as on the Modules page, ticked instead of typed -->
                  <div v-if="form.perms[p.id].on && form.perms[p.id].modules" class="ml-7">
                    <McpModuleAccess :kind="p.id" :access="form.perms[p.id].modules" :modules="data.targets.modules" :servers="data.targets.servers" :groups="data.targets.groups" :tasks="data.targets.tasks" />
                  </div>
                  <div v-else-if="form.perms[p.id].on && (p.scope || p.limits?.length)" class="ml-7 space-y-2">
                    <UFormField v-if="p.scope" :label="t('mcp.limitTo')" :hint="t('mcp.limitHint')" :description="t(`mcp.scopes.${p.scope}`)">
                      <UInput v-model="form.perms[p.id].targets" class="w-full font-mono" :placeholder="t('mcp.all')" />
                      <div v-if="suggestions(p.scope).length" class="mt-1 flex flex-wrap gap-1">
                        <UButton v-for="s in suggestions(p.scope)" :key="s.value" size="xs" color="neutral" variant="ghost" icon="i-lucide-plus" class="font-mono" :label="s.label" @click="addTarget(p.id, s.value)" />
                      </div>
                    </UFormField>
                    <div v-if="p.limits?.length" class="grid gap-3 md:grid-cols-2">
                      <template v-for="l in p.limits" :key="l.key">
                        <UFormField v-if="l.type === 'flag'" class="md:col-span-2">
                          <UCheckbox v-model="form.perms[p.id].limits[l.key]" :label="l.label" :description="l.hint" />
                        </UFormField>
                        <UFormField v-else :label="l.label" :description="l.hint" :required="l.required" :class="l.type === 'list' && !l.strict ? 'md:col-span-2' : ''">
                          <!-- fixed choices -->
                          <div v-if="l.type === 'list' && l.strict" class="flex flex-wrap gap-1">
                            <UButton v-for="o in l.options" :key="o" size="xs" :color="form.perms[p.id].limits[l.key].includes(o) ? 'primary' : 'neutral'" :variant="form.perms[p.id].limits[l.key].includes(o) ? 'solid' : 'soft'" :icon="form.perms[p.id].limits[l.key].includes(o) ? 'i-lucide-check' : undefined" :label="o" class="font-mono" @click="toggleOption(p.id, l.key, o)" />
                          </div>
                          <!-- patterns -->
                          <template v-else-if="l.type === 'list'">
                            <UTextarea v-model="form.perms[p.id].limits[l.key]" :rows="2" autoresize class="w-full font-mono" :placeholder="(l.placeholder || '').replaceAll('; ', '\n')" />
                            <div v-if="limitSuggestions(p, l).length" class="mt-1 flex max-h-28 flex-wrap gap-1 overflow-y-auto">
                              <UButton v-for="o in limitSuggestions(p, l)" :key="o" size="xs" color="neutral" variant="ghost" icon="i-lucide-plus" class="font-mono" :label="o" @click="addLine(p.id, l.key, o)" />
                            </div>
                          </template>
                          <UInput v-else-if="l.type === 'number'" v-model="form.perms[p.id].limits[l.key]" type="number" :min="l.min" :max="l.max" class="w-48" :placeholder="t('mcp.noLimit')" />
                          <div v-else-if="l.type === 'range'" class="flex items-center gap-2">
                            <UInput v-model="form.perms[p.id].limits[l.key].min" type="number" :min="l.min" :max="l.max" class="w-24" placeholder="min" />
                            <span class="text-muted">–</span>
                            <UInput v-model="form.perms[p.id].limits[l.key].max" type="number" :min="l.min" :max="l.max" class="w-24" placeholder="max" />
                          </div>
                        </UFormField>
                      </template>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </template>
        <template #footer>
          <div class="flex w-full flex-wrap items-center justify-between gap-2">
            <div class="text-sm" :class="blocked ? 'text-error' : 'text-muted'">{{ blocked ? t('mcp.mod.blocked', { p: blocked }) : t('mcp.summary', { p: selected.length, n: toolCount }) }}</div>
            <div class="flex gap-2">
              <UButton color="neutral" variant="ghost" :label="t('common.cancel')" @click="open = false" />
              <UButton :label="form.id ? t('mcp.save') : t('mcp.create')" :loading="busy" :disabled="!form.name.trim() || !!blocked" @click="save" />
            </div>
          </div>
        </template>
      </UModal>

      <!-- the secret, shown once -->
      <UModal v-model:open="secretOpen" :title="t('mcp.secretTitle', { name: secret.name })" :ui="{ content: 'max-w-3xl' }">
        <template #body>
          <div class="space-y-3">
            <UAlert color="warning" variant="subtle" icon="i-lucide-key-round" :title="t('mcp.secretHint')" />
            <div class="flex gap-2">
              <UInput :model-value="secret.value" readonly class="flex-1 font-mono" @focus="(e: any) => e.target.select()" />
              <UButton icon="i-lucide-copy" :label="t('mcp.copy')" @click="copy(secret.value)" />
            </div>
            <div>
              <div class="text-sm font-medium">{{ t('mcp.configClaude') }}</div>
              <div class="mt-1 flex gap-2">
                <pre class="flex-1 whitespace-pre-wrap break-all rounded bg-elevated p-2 text-xs">{{ claudeCmd }}</pre>
                <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-copy" @click="copy(claudeCmd)" />
              </div>
            </div>
            <div>
              <div class="text-sm font-medium">{{ t('mcp.configJson') }}</div>
              <div class="mt-1 flex gap-2">
                <pre class="flex-1 overflow-x-auto rounded bg-elevated p-2 text-xs">{{ jsonCfg }}</pre>
                <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-copy" @click="copy(jsonCfg)" />
              </div>
            </div>
          </div>
        </template>
        <template #footer>
          <div class="flex w-full justify-end"><UButton :label="t('common.close')" @click="secretOpen = false" /></div>
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
const { t, fmtDate } = useT()
const { put, post, del } = useApi()
const toast = useToast()
const { data, refresh } = useLoad<any>('/mcp', 30000)

const permById = computed<Record<string, any>>(() => Object.fromEntries((data.value?.catalog.permissions || []).map((p: any) => [p.id, p])))
const permsOf = (group: string) => (data.value?.catalog.permissions || []).filter((p: any) => p.group === group)
const riskColor = (r: string) => (r === 'high' ? 'error' : r === 'change' ? 'warning' : 'info')
function permLabel (id: string, g: any) {
  const lim = g.targets?.length ? ` (${g.targets.join(', ')})` : ''
  const n = Object.keys(g.limits || {}).length
  return id + lim + (n ? ` · ${t('mcp.limitCount', { n })}` : '')
}
/** Tooltip of a granted permission: its limits in words. */
function permTitle (id: string, g: any) {
  const def = permById.value[id]
  return Object.entries(g.limits || {}).map(([k, v]: [string, any]) => {
    const l = def?.limits?.find((x: any) => x.key === k)
    const val = Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? `${v.min ?? ''}..${v.max ?? ''}` : String(v)
    return `${l?.label || k}: ${val}`
  }).join('\n')
}

// ---- server on/off
async function setEnabled (v: boolean) {
  try { await put('/mcp', { enabled: v }); toast.add({ title: t('common.saved'), color: 'success' }); await refresh() } catch {}
}

// ---- clipboard (also on plain http, where navigator.clipboard is missing)
async function copy (text: string) {
  try {
    if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text)
    else {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.setAttribute('readonly', '')
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      ta.remove()
    }
    toast.add({ title: t('mcp.copied'), color: 'success', icon: 'i-lucide-check' })
  } catch {}
}

// ---- editor
interface PermForm { on: boolean; targets: string; limits: Record<string, any>; modules?: ModuleAccess }
const open = ref(false)
const busy = ref(false)
const form = reactive<{ id: string | null; name: string; enabled: boolean; expires: string; perms: Record<string, PermForm> }>({ id: null, name: '', enabled: true, expires: '', perms: {} })

/** Form value of a limit: list -> text (one pattern per line) or chosen options, number -> text, flag, range -> {min, max}. */
function limitForm (l: any, v?: any): any {
  switch (l.type) {
    case 'list': return l.strict ? [...(v || [])] : (v || []).join('\n')
    case 'number': return v === undefined ? '' : String(v)
    case 'flag': return !!v
    case 'range': return { min: v?.min === undefined ? '' : String(v.min), max: v?.max === undefined ? '' : String(v.max) }
  }
}
function emptyPerms (): Record<string, PermForm> {
  return Object.fromEntries((data.value?.catalog.permissions || []).map((p: any) => [p.id, {
    on: false, targets: '', limits: Object.fromEntries((p.limits || []).map((l: any) => [l.key, limitForm(l)])),
    ...(MODULE_PERMS.includes(p.id) ? { modules: moduleAccessFromGrant(p.id) } : {})
  }]))
}
function toggleOption (id: string, key: string, o: string) {
  const list: string[] = form.perms[id]!.limits[key]
  const i = list.indexOf(o)
  if (i >= 0) list.splice(i, 1)
  else list.push(o)
}
/** Entries the panel can suggest for a limit: its options plus what exists in the network. */
function limitSuggestions (p: any, l: any): string[] {
  const tg = data.value?.targets
  const out: string[] = [...(l.options || [])]
  if (tg) {
    if (l.key === 'scopes') out.push(...tg.groups.map((g: string) => `group:${g}`), ...tg.tasks.map((t: string) => `task:${t}`))
    if (l.key === 'contexts') out.push('global', ...tg.groups)
    if (p.id === 'module.settings' && l.key === 'keys') out.push(...tg.modules.flatMap((m: any) => (m.settings || []).map((k: string) => `${m.id}/${k}`)))
    if (p.id === 'module.action' && l.key === 'services') out.push(...tg.servers)
  }
  return [...new Set(out)]
}
function addLine (id: string, key: string, v: string) {
  const f = form.perms[id]!.limits
  const list = String(f[key] || '').split(/[\n;]/).map(x => x.trim()).filter(Boolean)
  if (!list.includes(v)) list.push(v)
  f[key] = list.join('\n')
}
function toLocalInput (iso: string | null) {
  if (!iso) return ''
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
function edit (tk: any) {
  const perms = emptyPerms()
  for (const [id, g] of Object.entries<any>(tk?.permissions || {})) {
    if (!perms[id]) continue
    const def = permById.value[id]
    perms[id] = {
      on: true, targets: (g.targets || []).join(', '), limits: Object.fromEntries((def?.limits || []).map((l: any) => [l.key, limitForm(l, g.limits?.[l.key])])),
      ...(MODULE_PERMS.includes(id as ModulePerm) ? { modules: moduleAccessFromGrant(id as ModulePerm, g) } : {})
    }
  }
  Object.assign(form, { id: tk?.id || null, name: tk?.name || '', enabled: tk ? tk.enabled : true, expires: toLocalInput(tk?.expires || null), perms })
  open.value = true
}

const selected = computed(() => Object.entries(form.perms).filter(([, v]) => v.on).map(([k]) => k))
/** A ticked module permission whose list would save "nothing" (= everything on the server) – blocks saving. */
const blocked = computed(() => selected.value.filter(id => form.perms[id]?.modules && moduleAccessProblem(form.perms[id]!.modules!)).map(id => permById.value[id]?.label || id).join(', '))
// + get_my_permissions, + get_job for permissions that start jobs (as on the server)
const JOB_PERMS = ['server.start', 'server.stop', 'server.restart', 'cloud.launch', 'automation.run']
const toolCount = computed(() => new Set(selected.value.flatMap(id => (permById.value[id]?.tools || []).map((x: any) => x.name))).size + 1 + (selected.value.some(id => JOB_PERMS.includes(id)) ? 1 : 0))

function groupState (g: string): boolean | 'indeterminate' {
  const list = permsOf(g)
  const on = list.filter((p: any) => form.perms[p.id]?.on).length
  return on === 0 ? false : on === list.length ? true : 'indeterminate'
}
function setGroup (g: string, on: boolean) {
  for (const p of permsOf(g)) form.perms[p.id]!.on = on
}

const presets = computed(() => {
  const all = data.value?.catalog.permissions || []
  return [
    { key: 'read', label: t('mcp.presetRead'), ids: all.filter((p: any) => p.risk === 'read').map((p: any) => p.id) },
    { key: 'mod', label: t('mcp.presetModeration'), ids: ['overview.read', 'players.read', 'server.logs', 'player.lists.read', 'player.whitelist.add', 'player.whitelist.remove', 'player.kick', 'player.ban', 'player.pardon'] },
    { key: 'ops', label: t('mcp.presetOps'), ids: ['overview.read', 'cloud.read', 'players.read', 'server.logs', 'server.start', 'server.stop', 'server.restart', 'cloud.launch', 'cloud.scale', 'network.broadcast'] },
    { key: 'none', label: t('mcp.presetNone'), ids: [] as string[] }
  ]
})
function applyPreset (ids: string[]) {
  for (const [id, v] of Object.entries(form.perms)) v.on = ids.includes(id)
}

function suggestions (scope: string): { label: string; value: string }[] {
  const tg = data.value?.targets
  if (!tg) return []
  const tasks = tg.tasks.map((x: string) => `task:${x}`)
  const groups = tg.groups.map((x: string) => `group:${x}`)
  switch (scope) {
    case 'servers': return [...tg.servers, ...tasks, ...groups].map((v: string) => ({ label: v, value: v }))
    case 'tasks': return tg.tasks.map((v: string) => ({ label: v, value: v }))
    case 'maintenance': return ['network', ...groups, ...tasks].map((v: string) => ({ label: v, value: v }))
    case 'modules': return tg.modules.map((m: any) => ({ label: m.id, value: m.id }))
    case 'actions': return tg.modules.flatMap((m: any) => [m.id, ...m.actions.map((a: string) => `${m.id}/${a}`)]).map((v: string) => ({ label: v, value: v }))
    case 'rules': return tg.rules.map((r: any) => ({ label: `${r.id} · ${r.name}`, value: String(r.id) }))
    case 'plans': return (tg.plans || []).map((x: any) => ({ label: `${x.id} · ${x.name}`, value: x.id }))
    case 'destinations': return [...groups, ...tg.servers.map((x: string) => `service:${x}`)].map((v: string) => ({ label: v, value: v }))
    default: return []
  }
}
function addTarget (id: string, v: string) {
  const f = form.perms[id]!
  const list = f.targets.split(',').map(x => x.trim()).filter(Boolean)
  if (!list.includes(v)) list.push(v)
  f.targets = list.join(', ')
}

const lines = (s: string) => s.split('\n').map(x => x.trim()).filter(Boolean)
function payload () {
  const permissions: Record<string, any> = {}
  for (const id of selected.value) {
    const def = permById.value[id]
    const f = form.perms[id]!
    if (f.modules) { permissions[id] = grantFromModuleAccess(id as ModulePerm, f.modules); continue }
    const g: any = {}
    if (def.scope && f.targets.trim()) g.targets = f.targets.split(',').map(x => x.trim()).filter(Boolean)
    const limits: Record<string, any> = {}
    for (const l of def.limits || []) {
      const v = f.limits[l.key]
      if (l.type === 'list') {
        const list = l.strict ? v : lines(String(v || '').replaceAll(';', '\n'))
        if (list.length) limits[l.key] = list
      } else if (l.type === 'number') {
        if (String(v).trim() !== '') limits[l.key] = Number(v)
      } else if (l.type === 'flag') {
        if (v) limits[l.key] = true
      } else if (l.type === 'range') {
        const r: any = {}
        if (String(v.min).trim() !== '') r.min = Number(v.min)
        if (String(v.max).trim() !== '') r.max = Number(v.max)
        if (Object.keys(r).length) limits[l.key] = r
      }
    }
    if (Object.keys(limits).length) g.limits = limits
    permissions[id] = g
  }
  return { name: form.name.trim(), enabled: form.enabled, expires: form.expires ? new Date(form.expires).toISOString() : null, permissions }
}
async function save () {
  busy.value = true
  try {
    if (form.id) await put(`/mcp/tokens/${form.id}`, payload())
    else showSecret(await post('/mcp/tokens', payload()))
    open.value = false
    toast.add({ title: t('common.saved'), color: 'success' })
    await refresh()
  } catch {} finally { busy.value = false }
}

async function toggle (tk: any) {
  try { await put(`/mcp/tokens/${tk.id}`, { enabled: !tk.enabled }); await refresh() } catch {}
}
async function regenerate (tk: any) {
  if (!confirm(t('mcp.regenerateConfirm', { name: tk.name }))) return
  try { showSecret(await post(`/mcp/tokens/${tk.id}/regenerate`)); await refresh() } catch {}
}
async function remove (tk: any) {
  if (!confirm(t('mcp.deleteConfirm', { name: tk.name }))) return
  try { await del(`/mcp/tokens/${tk.id}`); await refresh() } catch {}
}

// ---- secret dialog
const secretOpen = ref(false)
const secret = reactive({ name: '', value: '' })
function showSecret (r: any) {
  secret.name = r.name
  secret.value = r.secret
  secretOpen.value = true
}
const endpoint = computed(() => data.value?.endpoints?.find((u: string) => !u.includes('127.0.0.1')) || data.value?.endpoints?.[0] || 'http://127.0.0.1:8420/mcp')
const clientName = computed(() => 'craftdeck-' + (secret.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'mcp'))
const claudeCmd = computed(() => `claude mcp add --transport http ${clientName.value} ${endpoint.value} --header "Authorization: Bearer ${secret.value}"`)
const jsonCfg = computed(() => JSON.stringify({ mcpServers: { [clientName.value]: { type: 'http', url: endpoint.value, headers: { Authorization: `Bearer ${secret.value}` } } } }, null, 2))
</script>
