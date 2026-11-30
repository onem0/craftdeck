<template>
  <!-- the entries of one section (map) or list (seq) -->
  <div>
    <template v-for="c in node.children" :key="c.id">
      <div v-if="ctx.visible(c)">
        <!-- a section or list: collapsible -->
        <template v-if="c.kind === 'map' || c.kind === 'seq'">
          <div class="group flex items-center gap-1 rounded px-1 py-0.5 hover:bg-elevated/60">
            <button type="button" class="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left" :aria-expanded="ctx.isOpen(c.id)" @click="ctx.toggle(c.id)">
              <UIcon :name="ctx.isOpen(c.id) ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-4 shrink-0 text-muted" />
              <span class="truncate font-mono text-sm font-semibold" :class="isItem ? 'text-muted' : ''">{{ label(c) }}</span>
              <span class="shrink-0 font-mono text-xs text-muted">{{ count(c) }}</span>
              <span v-if="!ctx.isOpen(c.id) && preview(c)" class="truncate text-xs text-muted">{{ preview(c) }}</span>
            </button>
            <UButton v-if="!c.readonly" size="xs" color="neutral" variant="ghost" icon="i-lucide-x" class="sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100" :title="ctx.t('yaml.remove')" :aria-label="ctx.t('yaml.remove')" @click="ctx.remove(c.path)" />
          </div>
          <p v-if="c.comment" class="ml-6 line-clamp-2 whitespace-pre-line text-xs text-muted" :title="c.comment">{{ c.comment }}</p>
          <div v-if="ctx.isOpen(c.id)" class="ml-2 border-l border-default pl-3">
            <YamlNode :node="c" />
          </div>
        </template>
        <!-- a single value -->
        <div v-else class="group grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 rounded px-1 py-1 hover:bg-elevated/60" :class="isItem ? 'sm:grid-cols-[3rem_minmax(0,1fr)_auto]' : 'sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)_auto]'">
          <span class="col-span-2 min-w-0 font-mono text-sm break-all sm:col-span-1 sm:pt-1.5" :class="isItem ? 'text-muted' : ''">{{ label(c) }}</span>
          <YamlValue :node="c" />
          <UButton v-if="!c.readonly" size="xs" color="neutral" variant="ghost" icon="i-lucide-x" class="mt-0.5 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100" :title="ctx.t('yaml.remove')" :aria-label="ctx.t('yaml.remove')" @click="ctx.remove(c.path)" />
          <p v-if="c.comment" class="col-span-2 line-clamp-2 whitespace-pre-line text-xs text-muted sm:col-span-3" :title="c.comment">{{ c.comment }}</p>
        </div>
      </div>
    </template>

    <!-- add an entry -->
    <div v-if="!ctx.searching() && !node.readonly" class="py-1">
      <UButton v-if="node.kind === 'seq'" size="xs" color="neutral" variant="ghost" icon="i-lucide-plus" :label="ctx.t('yaml.addItem')" @click="ctx.append(node)" />
      <template v-else-if="node.kind === 'map'">
        <form v-if="adding" class="flex flex-wrap items-center gap-1" @submit.prevent="addKey">
          <UInput ref="keyInput" v-model="newKey" size="xs" :placeholder="ctx.t('yaml.keyName')" class="w-48 font-mono" @keydown.esc="adding = false" />
          <USelect v-model="newType" size="xs" :items="types" class="w-28" />
          <UButton type="submit" size="xs" icon="i-lucide-check" :disabled="!newKey.trim()" :aria-label="ctx.t('yaml.addKey')" />
          <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-x" :aria-label="ctx.t('common.cancel')" @click="adding = false" />
        </form>
        <UButton v-else size="xs" color="neutral" variant="ghost" icon="i-lucide-plus" :label="ctx.t('yaml.addKey')" @click="startAdd" />
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { YNode } from '~/utils/yamlEdit'
import type { YamlCtx } from './YamlEditor.vue'

const props = defineProps<{ node: YNode }>()
const ctx = inject('yaml') as YamlCtx
const isItem = computed(() => props.node.kind === 'seq')
const label = (c: YNode) => isItem.value ? `#${c.label}` : c.label
const count = (c: YNode) => c.kind === 'seq' ? `[${c.children!.length}]` : `{${c.children!.length}}`

/** for a collapsed list item: its first value, e.g. "id: 2" */
function preview (c: YNode): string {
  if (!isItem.value || c.kind !== 'map') return ''
  const f = c.children?.find(x => x.kind === 'scalar')
  return f ? `${f.label}: ${String(f.value ?? '')}`.slice(0, 80) : ''
}

const adding = ref(false)
const newKey = ref('')
const newType = ref<'text' | 'number' | 'bool' | 'list' | 'section'>('text')
const types = computed(() => (['text', 'number', 'bool', 'list', 'section'] as const).map(v => ({ label: ctx.t(`yaml.types.${v}`), value: v })))
const keyInput = ref<any>(null)
async function startAdd () {
  adding.value = true
  newKey.value = ''
  await nextTick()
  keyInput.value?.inputRef?.focus?.()
}
function addKey () {
  const k = newKey.value.trim()
  if (!k) return
  const v = { text: '', number: 0, bool: false, list: 'list', section: 'section' }[newType.value] as any
  ctx.addKey(props.node, k, v)
  adding.value = false
}
</script>
