<template>
  <div class="space-y-3">
    <UCheckbox v-model="access.all" :label="t(`mcp.mod.all.${kind.split('.')[1]}`)" />

    <template v-if="!access.all">
      <div v-if="!list.length" class="text-sm text-muted">{{ t('mcp.mod.none') }}</div>
      <div v-for="m in list" :key="m.id" class="rounded-md border border-default">
        <div class="flex flex-wrap items-center gap-2 bg-elevated/40 px-2 py-1.5">
          <UButton v-if="kind !== 'module.read' && hasItems(m)" size="xs" color="neutral" variant="ghost" :icon="isOpen(m.id) ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" :aria-label="m.name" @click="open[m.id] = !isOpen(m.id)" />
          <UCheckbox :model-value="moduleState(m.id)" :label="m.name" @update:model-value="(v: any) => setModule(m.id, !!v)" />
          <code class="text-xs text-muted">{{ m.id }}</code>
          <UBadge v-if="!m.known" size="sm" color="neutral" variant="subtle" :label="t('mcp.mod.offline')" />
          <span v-if="kind !== 'module.read'" class="ml-auto text-xs text-muted">{{ summary(m) }}</span>
        </div>

        <!-- settings: sections with their settings, as on the Modules page -->
        <div v-if="kind === 'module.settings' && isOpen(m.id) && hasItems(m)" class="space-y-3 px-3 py-2">
          <div v-for="sec in m.sections" :key="sec.id">
            <div class="mb-1 text-sm font-medium">{{ sec.label }}</div>
            <div class="grid gap-x-4 gap-y-1 md:grid-cols-2">
              <UCheckbox v-for="f in sec.fields" :key="f.key" :model-value="moduleAll(m.id) || access.picked.includes(`${m.id}/${f.key}`)" :disabled="moduleAll(m.id)"
                         :label="f.label" :description="f.description ? `${f.key} – ${f.description}` : f.key" @update:model-value="(v: any) => toggle(`${m.id}/${f.key}`, !!v)" />
            </div>
          </div>
        </div>

        <!-- actions -->
        <div v-if="kind === 'module.action' && isOpen(m.id) && hasItems(m)" class="grid gap-x-4 gap-y-1 px-3 py-2 md:grid-cols-2">
          <UCheckbox v-for="a in m.actions" :key="a.id" :model-value="moduleAll(m.id) || access.picked.includes(`${m.id}/${a.id}`)" :disabled="moduleAll(m.id)"
                     :label="a.label" :description="a.id" @update:model-value="(v: any) => toggle(`${m.id}/${a.id}`, !!v)" />
        </div>
      </div>
    </template>

    <!-- where: scopes of settings, services of actions -->
    <div v-if="kind !== 'module.read'" class="space-y-2 border-t border-default pt-3">
      <UCheckbox v-model="access.whereAll" :label="t(kind === 'module.settings' ? 'mcp.mod.everywhere' : 'mcp.mod.everyService')" />
      <div v-if="!access.whereAll" class="space-y-2">
        <div v-for="grp in whereGroups" :key="grp.label">
          <div class="mb-1 text-xs text-muted">{{ grp.label }}</div>
          <div class="flex flex-wrap gap-x-4 gap-y-1">
            <UCheckbox v-for="o in grp.items" :key="o.value" :model-value="access.where.includes(o.value)" :label="o.label" @update:model-value="(v: any) => toggleWhere(o.value, !!v)" />
          </div>
        </div>
      </div>
    </div>

    <!-- rules from the API/CLI the list cannot show -->
    <div v-if="access.extra.length || access.extraWhere.length || access.keep.params" class="space-y-1 rounded-md bg-elevated/40 p-2">
      <div class="text-xs text-muted">{{ t('mcp.mod.extra') }}</div>
      <div class="flex flex-wrap gap-1">
        <UBadge v-for="x in access.extra" :key="'e' + x" color="neutral" variant="outline" class="font-mono">{{ x }}<UButton size="xs" color="neutral" variant="link" icon="i-lucide-x" :aria-label="t('common.delete')" @click="access.extra = access.extra.filter(y => y !== x)" /></UBadge>
        <UBadge v-for="x in access.extraWhere" :key="'w' + x" color="neutral" variant="outline" class="font-mono">{{ x }}<UButton size="xs" color="neutral" variant="link" icon="i-lucide-x" :aria-label="t('common.delete')" @click="access.extraWhere = access.extraWhere.filter(y => y !== x)" /></UBadge>
        <UBadge v-if="access.keep.params" color="neutral" variant="outline" class="font-mono">params: {{ (access.keep.params as string[]).join(', ') }}<UButton size="xs" color="neutral" variant="link" icon="i-lucide-x" :aria-label="t('common.delete')" @click="delete access.keep.params" /></UBadge>
      </div>
    </div>

    <div v-if="problem" class="text-sm text-error">{{ t(`mcp.mod.problem.${problem}`) }}</div>
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{
  kind: ModulePerm
  access: ModuleAccess
  modules: { id: string; name: string; online?: boolean; sections: { id: string; label: string; fields: { key: string; label: string; description?: string }[] }[]; actions: { id: string; label: string }[] }[]
  servers: string[]
  groups: string[]
  tasks: string[]
}>()
const { t } = useT()
// a reactive object of the page, changed in place (the page may hand over a new one when another token is edited)
const access = computed(() => props.access)
const open = reactive<Record<string, boolean>>({})

/** Known modules plus modules the token names that are not connected now. */
const list = computed(() => {
  const known = props.modules.map(m => ({ ...m, known: true }))
  const named = new Set(props.access.picked.map(p => p.split('/')[0]!))
  for (const id of named) if (!known.some(m => m.id === id)) known.push({ id, name: id, sections: [], actions: [], known: false })
  return known
})
const hasItems = (m: any) => (props.kind === 'module.settings' ? m.sections.some((s: any) => s.fields.length) : m.actions.length > 0)
// open like the Modules page; the arrow folds a module away
const isOpen = (id: string) => open[id] ?? true
const allKey = (id: string) => (props.kind === 'module.read' ? id : `${id}/*`)
const moduleAll = (id: string) => props.access.picked.includes(allKey(id))
function moduleState (id: string): boolean | 'indeterminate' {
  if (moduleAll(id)) return true
  return props.access.picked.some(p => p.startsWith(id + '/')) ? 'indeterminate' : false
}
function setModule (id: string, on: boolean) {
  props.access.picked = props.access.picked.filter(p => p !== id && !p.startsWith(id + '/'))
  if (on) props.access.picked.push(allKey(id))
}
function toggle (entry: string, on: boolean) {
  props.access.picked = props.access.picked.filter(p => p !== entry)
  if (on) props.access.picked.push(entry)
}
function summary (m: any): string {
  if (moduleAll(m.id)) return t(props.kind === 'module.settings' ? 'mcp.mod.allSettings' : 'mcp.mod.allActions')
  const n = props.access.picked.filter(p => p.startsWith(m.id + '/')).length
  const total = props.kind === 'module.settings' ? m.sections.reduce((a: number, s: any) => a + s.fields.length, 0) : m.actions.length
  return t('mcp.mod.count', { n, total })
}

const whereGroups = computed(() => {
  if (props.kind === 'module.action') return [{ label: t('mcp.mod.services'), items: props.servers.map(s => ({ label: s, value: s })) }]
  return [
    { label: t('mcp.mod.network'), items: [{ label: t('mcp.mod.wholeNetwork'), value: 'network' }] },
    { label: t('mcp.mod.groups'), items: [{ label: t('mcp.mod.everyGroup'), value: 'group' }, ...props.groups.map(g => ({ label: g, value: `group:${g}` }))] },
    { label: t('mcp.mod.tasks'), items: [{ label: t('mcp.mod.everyTask'), value: 'task' }, ...props.tasks.map(x => ({ label: x, value: `task:${x}` }))] },
    { label: t('mcp.mod.services'), items: [{ label: t('mcp.mod.everyServiceShort'), value: 'service' }, ...props.servers.map(s => ({ label: s, value: `service:${s}` }))] }
  ]
})
function toggleWhere (v: string, on: boolean) {
  props.access.where = props.access.where.filter(x => x !== v)
  if (on) props.access.where.push(v)
}

const problem = computed(() => moduleAccessProblem(props.access))
</script>
