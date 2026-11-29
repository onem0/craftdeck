<template>
  <div v-if="data" class="space-y-4">
    <div class="flex flex-wrap items-center gap-2">
      <UInput v-model="q" icon="i-lucide-search" :placeholder="t('props.search')" class="w-64" />
      <UButton color="neutral" variant="soft" :label="raw ? t('common.form') : t('common.raw')" :icon="raw ? 'i-lucide-list' : 'i-lucide-code'" @click="raw = !raw" />
      <div class="flex-1" />
      <UBadge v-if="dirtyCount" color="warning" variant="subtle" :label="`${dirtyCount} ×`" />
      <UButton icon="i-lucide-save" :label="t('common.save')" :disabled="!dirtyCount" :loading="busy" @click="save" />
    </div>
    <pre v-if="raw" class="max-h-[65vh] overflow-auto rounded bg-elevated p-3 text-xs">{{ data.raw }}</pre>
    <template v-else>
      <UCard v-for="cat in cats" :key="cat">
        <template #header><div class="font-semibold">{{ t(`props.categories.${cat}`) }}</div></template>
        <div class="divide-y divide-default">
          <div v-for="p in shown(cat)" :key="p.key" class="grid gap-2 py-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,18rem)] sm:items-center">
            <div>
              <code class="text-sm">{{ p.key }}</code>
              <UBadge v-if="edits[p.key] !== undefined" class="ml-1" size="sm" color="warning" variant="subtle" label="•" />
              <div class="text-xs text-muted">{{ p.en }}</div>
            </div>
            <USwitch v-if="p.type === 'bool'" :model-value="val(p.key) === 'true'" @update:model-value="(v: boolean) => set(p.key, String(v))" />
            <USelect v-else-if="p.type === 'enum'" :model-value="val(p.key)" :items="p.options" @update:model-value="(v: string) => set(p.key, v)" />
            <UInput v-else :model-value="val(p.key)" :type="p.type === 'int' ? 'number' : 'text'" @update:model-value="(v: string | number) => set(p.key, String(v))" />
          </div>
        </div>
      </UCard>
      <UCard v-if="other.length">
        <template #header><div class="font-semibold">{{ t('props.unknownKeys') }}</div></template>
        <div class="divide-y divide-default">
          <div v-for="k in other" :key="k" class="grid gap-2 py-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,18rem)] sm:items-center">
            <code class="text-sm">{{ k }}</code>
            <UInput :model-value="val(k)" :disabled="SECRET_KEYS.has(k)" @update:model-value="(v: string | number) => set(k, String(v))" />
          </div>
        </div>
      </UCard>
    </template>
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{ id: string }>()
const emit = defineEmits<{ changed: [] }>()
const { t, lang } = useT()
const { get, put } = useApi()
const toast = useToast()
const data = ref<{ values: Record<string, string>; raw: string } | null>(null)
const edits = ref<Record<string, string>>({})
const q = ref('')
const raw = ref(false)
const busy = ref(false)
const cats = ['network', 'security', 'players', 'gameplay', 'world', 'performance', 'other'] as const
async function load () { data.value = await get(`/servers/${props.id}/properties`); edits.value = {} }
onMounted(load)
const known = new Set(PROPERTIES.map(p => p.key))
const match = (k: string, txt = '') => !q.value || (k + ' ' + txt).toLowerCase().includes(q.value.toLowerCase())
const shown = (cat: string) => PROPERTIES.filter(p => p.cat === cat && match(p.key, p.en) && (data.value!.values[p.key] !== undefined || p.key in edits.value))
const other = computed(() => data.value ? Object.keys(data.value.values).filter(k => !known.has(k) && match(k)).sort() : [])
const val = (k: string) => edits.value[k] ?? data.value?.values[k] ?? ''
function set (k: string, v: string) {
  if (v === data.value?.values[k]) delete edits.value[k]
  else edits.value[k] = v
}
const dirtyCount = computed(() => Object.keys(edits.value).length)
async function save () {
  busy.value = true
  try {
    await put(`/servers/${props.id}/properties`, { changes: edits.value })
    toast.add({ title: t('common.saved'), description: t('props.saveHint'), color: 'success' })
    await load()
    emit('changed')
  } catch {} finally { busy.value = false }
}
</script>
