<template>
  <div class="space-y-3">
    <!-- parents / groups -->
    <div>
      <div class="mb-1 text-sm font-medium">{{ holder === 'group' ? t('perms.parents') : t('perms.memberOf') }}</div>
      <div class="flex flex-wrap items-center gap-2">
        <UBadge v-for="n in inherits" :key="n.key + ctxText(n.contexts)" variant="subtle" class="gap-1">
          {{ n.group }}<span v-if="Object.keys(n.contexts).length" class="text-muted"> ({{ ctxText(n.contexts) }})</span><span v-if="n.expiry" class="text-muted"> ⏱ {{ exp(n.expiry) }}</span>
          <button class="ml-1" :aria-label="t('common.delete')" @click="emit('change', { op: holder === 'group' ? 'group.parent.remove' : 'user.group.remove', [holder]: name, [holder === 'group' ? 'parent' : 'group']: n.group, contexts: n.contexts })">×</button>
        </UBadge>
        <USelect v-model="addGroup" :items="groups.map(g => ({ label: g, value: g }))" :placeholder="t('perms.addGroup')" class="w-40" />
        <UButton size="xs" icon="i-lucide-plus" :disabled="!addGroup" @click="emit('change', { op: holder === 'group' ? 'group.parent.add' : 'user.group.add', [holder]: name, [holder === 'group' ? 'parent' : 'group']: addGroup, contexts: ctx(), duration: dur() }); addGroup = ''" />
      </div>
    </div>
    <!-- add a node -->
    <div class="flex flex-wrap items-end gap-2 rounded border border-default p-2">
      <UFormField :label="t('perms.node')"><UInput v-model="node" placeholder="some.permission" class="w-64 font-mono" /></UFormField>
      <UFormField :label="t('perms.value')"><USelect v-model="value" :items="[{ label: 'true', value: true }, { label: 'false', value: false }]" class="w-24" /></UFormField>
      <UFormField :label="t('perms.server')"><UInput v-model="server" placeholder="lobby" class="w-28 font-mono" /></UFormField>
      <UFormField :label="t('perms.world')"><UInput v-model="world" class="w-28 font-mono" /></UFormField>
      <UFormField :label="t('perms.expires')"><USelect v-model="duration" :items="durations" class="w-32" /></UFormField>
      <UButton icon="i-lucide-plus" :label="t('common.add')" :disabled="!node" @click="emit('change', { op: `${holder}.node.set`, [holder]: name, node, value, contexts: ctx(), duration: dur() }); node = ''" />
    </div>
    <div class="text-xs text-muted">{{ t('perms.contextHint') }}</div>
    <!-- nodes -->
    <table class="min-w-full text-sm">
      <thead><tr class="text-left text-muted"><th class="px-2 py-1">{{ t('perms.node') }}</th><th class="px-2 py-1">{{ t('perms.value') }}</th><th class="px-2 py-1">{{ t('perms.contexts') }}</th><th class="px-2 py-1">{{ t('perms.expires') }}</th><th /></tr></thead>
      <tbody>
        <tr v-for="n in perms" :key="n.key + ctxText(n.contexts)" class="border-t border-default">
          <td class="px-2 py-1 font-mono">{{ n.type === 'meta' ? `meta ${n.metaKey}=${n.metaValue}` : n.type === 'prefix' || n.type === 'suffix' ? `${n.type} ${n.text} (${n.priority})` : n.key }}</td>
          <td class="px-2 py-1"><UBadge :color="n.value ? 'success' : 'error'" variant="subtle" :label="String(n.value)" /></td>
          <td class="px-2 py-1 font-mono text-xs">{{ ctxText(n.contexts) }}</td>
          <td class="px-2 py-1 text-xs">{{ n.expiry ? exp(n.expiry) : '' }}</td>
          <td class="px-2 py-1 text-right"><UButton v-if="n.type === 'permission'" size="xs" color="error" variant="ghost" icon="i-lucide-x" @click="emit('change', { op: `${holder}.node.unset`, [holder]: name, node: n.key, contexts: n.contexts })" /></td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{ nodes: any[]; groups: string[]; holder: 'group' | 'user'; name: string }>()
const emit = defineEmits<{ change: [any] }>()
const { t } = useT()
const node = ref('')
const value = ref(true)
const server = ref('')
const world = ref('')
const duration = ref(0)
const addGroup = ref('')
const durations = computed(() => [
  { label: t('perms.permanent'), value: 0 }, { label: '1 h', value: 3600 }, { label: '1 day', value: 86400 }, { label: '7 days', value: 604800 }, { label: '30 days', value: 2592000 }
])
const inherits = computed(() => props.nodes.filter(n => n.type === 'inheritance'))
const perms = computed(() => props.nodes.filter(n => !['inheritance', 'weight', 'display_name'].includes(n.type)))
const ctx = () => ({ ...(server.value ? { server: server.value } : {}), ...(world.value ? { world: world.value } : {}) })
const dur = () => duration.value || undefined
const ctxText = (c: Record<string, string[]>) => Object.entries(c || {}).map(([k, v]) => `${k}=${(v as string[]).join('|')}`).join(' ') || 'global'
const exp = (s: number) => new Date(s * 1000).toLocaleString()
</script>
