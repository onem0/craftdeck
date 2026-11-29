<template>
  <UFormField :label="label" :description="desc" :hint="inherited ? t('modules.inherited') : undefined">
    <div class="flex items-start gap-2">
      <div class="min-w-0 flex-1">
        <USwitch v-if="field.type === 'bool'" :model-value="!!value" @update:model-value="emitV" />
        <UInput v-else-if="field.type === 'int' || field.type === 'double'" :model-value="value" type="number" :min="field.min" :max="field.max" :step="field.type === 'int' ? 1 : 'any'" class="w-40" @update:model-value="(v: any) => emitV(v === '' ? null : Number(v))" />
        <USelect v-else-if="field.type === 'enum'" :model-value="value" :items="field.options || []" class="w-56" @update:model-value="emitV" />
        <div v-else-if="field.type === 'color'" class="flex items-center gap-2">
          <input type="color" :value="value || '#000000'" class="h-8 w-10 rounded border border-default bg-transparent" @input="(e: any) => emitV(e.target.value)">
          <UInput :model-value="value" class="w-32 font-mono" @update:model-value="emitV" />
        </div>
        <UInput v-else-if="field.type === 'datetime'" :model-value="value" type="datetime-local" step="60" class="w-64" @update:model-value="emitV" />
        <UTextarea v-else-if="field.type === 'text' || field.type === 'minimessage'" :model-value="value" :rows="String(value || '').length > 80 ? 3 : 1" autoresize class="w-full font-mono" @update:model-value="emitV" />
        <UTextarea v-else-if="field.type === 'list'" :model-value="listText" :rows="3" autoresize class="w-full font-mono" :placeholder="t('modules.oneLine')" @update:model-value="setList" />
        <div v-else-if="field.type === 'position'" class="flex flex-wrap gap-1">
          <UInput v-for="a in ['x', 'y', 'z', 'yaw', 'pitch']" :key="a" :model-value="value?.[a]" type="number" step="0.5" :placeholder="a" class="w-24" @update:model-value="(v: any) => emitV({ ...(value || {}), [a]: v === '' ? undefined : Number(v) })" />
        </div>
        <template v-else-if="field.type === 'json' || field.type === 'map'">
          <UTextarea :model-value="jsonText" :rows="6" autoresize class="w-full font-mono text-xs" @update:model-value="setJson" />
          <div v-if="jsonError" class="text-xs text-error">{{ t('modules.jsonInvalid') }}: {{ jsonError }}</div>
        </template>
        <UInput v-else :model-value="value" class="w-full font-mono" @update:model-value="emitV" />
      </div>
      <UButton v-if="!inherited && resettable" size="xs" color="neutral" variant="ghost" icon="i-lucide-undo-2" :title="t('modules.reset')" @click="$emit('reset')" />
    </div>
  </UFormField>
</template>

<script setup lang="ts">
const props = defineProps<{ field: any; value: any; inherited?: boolean; resettable?: boolean }>()
const emit = defineEmits<{ 'update:value': [v: any]; reset: [] }>()
const { t } = useT()
const label = computed(() => props.field.label?.en || props.field.key)
const desc = computed(() => props.field.description?.en)
const listText = computed(() => Array.isArray(props.value) ? props.value.join('\n') : '')
const jsonText = ref(JSON.stringify(props.value ?? null, null, 2))
const jsonError = ref('')
watch(() => props.value, (v) => { if (!jsonError.value) jsonText.value = JSON.stringify(v ?? null, null, 2) })
function emitV (v: any) { emit('update:value', v) }
function setList (txt: string) {
  const items = txt.split('\n').map(x => x.trim()).filter(Boolean)
  const numeric = ['int', 'double'].includes(props.field.itemType)
  emit('update:value', numeric ? items.map(Number) : items)
}
function setJson (txt: string) {
  jsonText.value = txt
  try { const v = JSON.parse(txt); jsonError.value = ''; emit('update:value', v) } catch (e: any) { jsonError.value = e.message }
}
</script>
