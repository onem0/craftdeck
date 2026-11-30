<template>
  <div class="space-y-2">
    <UAlert
      v-if="parsed.error"
      color="warning"
      variant="subtle"
      icon="i-lucide-triangle-alert"
      :title="parsed.error === 'multi-document' ? t('yaml.multiDoc') : t('yaml.parseError')"
      :description="parsed.error === 'multi-document' ? undefined : (parsed.line ? t('yaml.line', { n: parsed.line }) + ': ' : '') + parsed.error"
      :actions="[{ label: t('yaml.editAsText'), color: 'neutral', variant: 'soft', size: 'xs', onClick: () => emit('text') }]"
    />
    <template v-else>
      <div class="flex flex-wrap items-center gap-1">
        <UInput v-model="q" size="sm" icon="i-lucide-search" :placeholder="t('yaml.search')" class="w-60" />
        <UButton size="sm" color="neutral" variant="ghost" icon="i-lucide-chevrons-up-down" :title="t('yaml.expandAll')" :aria-label="t('yaml.expandAll')" @click="expandAll" />
        <UButton size="sm" color="neutral" variant="ghost" icon="i-lucide-chevrons-down-up" :title="t('yaml.collapseAll')" :aria-label="t('yaml.collapseAll')" @click="open.clear()" />
        <UButton v-if="history.length" size="sm" color="neutral" variant="ghost" icon="i-lucide-undo-2" :label="t('yaml.undo')" @click="undo" />
      </div>
      <div class="h-[60vh] resize-y overflow-auto rounded border border-default p-2">
        <details v-if="header" class="mb-2 text-xs text-muted">
          <summary class="cursor-pointer select-none">{{ t('yaml.header') }}</summary>
          <pre class="mt-1 whitespace-pre-wrap font-mono">{{ header }}</pre>
        </details>
        <YamlNode v-if="tree && tree.kind !== 'scalar' && tree.kind !== 'alias'" :node="tree" />
        <div v-else-if="tree" class="max-w-xl"><YamlValue :node="tree" /></div>
        <template v-else>
          <div class="mb-2 text-sm text-muted">{{ t('yaml.empty') }}</div>
          <YamlNode :node="emptyRoot" />
        </template>
        <div v-if="matches && !matches.size" class="text-sm text-muted">{{ t('yaml.noMatch') }}</div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
// Visual editor for a YAML file: a tree of the keys with a fitting input per value. Every change goes through
// app/utils/yamlEdit.ts, which changes only the edited spot of the text (comments and formatting stay).
import type { EditResult, NewValue, YNode, YPath, YScalar } from '~/utils/yamlEdit'

const props = defineProps<{ modelValue: string; baseline: string }>()
const emit = defineEmits<{ 'update:modelValue': [text: string]; text: [] }>()
const { t } = useT()
const toast = useToast()

const parsed = computed(() => parseYaml(props.modelValue))
const tree = computed(() => parsed.value.doc ? yamlTree(parsed.value.doc) : null)
const header = computed(() => parsed.value.doc ? yamlHeader(parsed.value.doc) : '')
const emptyRoot: YNode = { id: '[]', path: [], label: '', kind: 'map', comment: '', children: [], leaves: 0 }
// the style of each value in the saved file (quotes, "20.0") is kept while typing
const baselineDoc = computed(() => parseYaml(props.baseline).doc)

// ---------------------------------------------------------------- open sections, search
const open = reactive(new Set<string>())
const history = ref<string[]>([]) // texts before structural changes (undo)
const q = ref('')
function allCollections (n: YNode | null, out: string[] = []): string[] {
  if (!n) return out
  if (n.children) { out.push(n.id); n.children.forEach(c => allCollections(c, out)) }
  return out
}
function expandAll () { allCollections(tree.value).forEach(id => open.add(id)) }
// small files open completely, big ones show the top level (the editor is created anew for every file)
if ((tree.value?.leaves ?? 0) <= 60) expandAll()

/** ids of the nodes that match the search (with their parents); null without a search */
const matches = computed(() => {
  const s = q.value.trim().toLowerCase()
  if (!s || !tree.value) return null
  const out = new Set<string>()
  const addAll = (n: YNode) => { out.add(n.id); n.children?.forEach(addAll) }
  const visit = (n: YNode, trail: string): boolean => {
    const name = trail + n.label
    if (n.path.length && (name.toLowerCase().includes(s) || (n.kind === 'scalar' && String(n.value ?? '').toLowerCase().includes(s)))) { addAll(n); return true }
    let hit = false
    for (const c of n.children || []) if (visit(c, n.path.length ? name + '.' : '')) hit = true
    if (hit) out.add(n.id)
    return hit
  }
  visit(tree.value, '')
  return out
})

// ---------------------------------------------------------------- edits
let warned = false
function apply (fn: () => EditResult, undoable = false) {
  try {
    const r = fn()
    if (r.text === props.modelValue) return
    if (undoable) history.value = [...history.value.slice(-49), props.modelValue]
    emit('update:modelValue', r.text)
    if (r.reformatted && !warned) { warned = true; toast.add({ title: t('yaml.reformatted'), color: 'warning', icon: 'i-lucide-info' }) }
  } catch (e: any) {
    toast.add({ title: t('common.error'), description: e?.message, color: 'error', icon: 'i-lucide-circle-alert' })
  }
}
function undo () {
  const prev = history.value[history.value.length - 1]
  if (prev === undefined) return
  history.value = history.value.slice(0, -1)
  emit('update:modelValue', prev)
}

const ctx = {
  t,
  isOpen: (id: string) => !!matches.value || open.has(id),
  toggle: (id: string) => { if (open.has(id)) open.delete(id); else open.add(id) },
  visible: (n: YNode) => !matches.value || matches.value.has(n.id),
  searching: () => !!matches.value,
  set: (path: YPath, value: YScalar, numberSource?: string) => {
    // values that are not in the saved file yet (new items/keys) are written without quotes when possible
    const style = yamlStyleAt(baselineDoc.value, path)
    apply(() => yamlSetValue(props.modelValue, path, value, { style: style.type ? style : { type: 'PLAIN' }, numberSource }))
  },
  remove: (path: YPath) => apply(() => yamlRemove(props.modelValue, path), true),
  append: (n: YNode) => {
    const last = n.children?.[n.children.length - 1]
    const value: YScalar | undefined = !last ? '' : last.kind !== 'scalar' ? undefined : last.type === 'number' ? 0 : last.type === 'bool' ? false : ''
    apply(() => yamlAppend(props.modelValue, n.path, value), true)
    open.add(n.id)
    if (last && last.kind !== 'scalar') open.add(JSON.stringify([...n.path, n.children!.length]))
  },
  addKey: (n: YNode, key: string, value: NewValue) => {
    apply(() => yamlAddKey(props.modelValue, n.path, key, value), true)
    open.add(n.id)
    if (value === 'list' || value === 'section') open.add(JSON.stringify([...n.path, key]))
  }
}
export type YamlCtx = typeof ctx
provide('yaml', ctx)
</script>
