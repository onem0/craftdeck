<template>
  <!-- the input for one YAML value -->
  <div class="min-w-0">
    <div v-if="node.readonly" class="flex items-center gap-1 pt-1 text-sm text-muted" :title="ctx.t('yaml.readonly')">
      <UIcon name="i-lucide-lock" class="size-3.5 shrink-0" />
      <code class="break-all">{{ node.value }}</code>
    </div>
    <USwitch v-else-if="node.type === 'bool'" :model-value="!!node.value" class="pt-1" @update:model-value="(v: boolean) => ctx.set(node.path, v)" />
    <UInput
      v-else-if="node.type === 'number'"
      :model-value="draft"
      inputmode="decimal"
      class="w-44 font-mono"
      :color="numberOk ? undefined : 'error'"
      :highlight="!numberOk"
      :title="numberOk ? undefined : ctx.t('yaml.invalidNumber')"
      @update:model-value="setNumber"
    />
    <UTextarea
      v-else-if="long"
      :model-value="text"
      autoresize
      :rows="1"
      :maxrows="14"
      class="w-full font-mono"
      :placeholder="node.type === 'null' ? 'null' : undefined"
      @update:model-value="setText"
    />
    <UInput v-else :model-value="text" class="w-full font-mono" :placeholder="node.type === 'null' ? 'null' : undefined" @update:model-value="setText" />
  </div>
</template>

<script setup lang="ts">
import type { YNode } from '~/utils/yamlEdit'
import type { YamlCtx } from './YamlEditor.vue'

const props = defineProps<{ node: YNode }>()
const ctx = inject('yaml') as YamlCtx

const text = computed(() => props.node.value === null || props.node.value === undefined ? '' : String(props.node.value))
// decided once, so that the input is not swapped (and loses focus) while typing
const long = ref(!!props.node.multiline || text.value.length > 70)

// an empty value stays empty (null) when it is cleared again; everything typed is text
const wasNull = props.node.type === 'null'
function setText (v: string | number) {
  const s = String(v ?? '')
  ctx.set(props.node.path, s === '' && wasNull ? null : s)
}

// numbers: the typed text is kept while it is being typed ("1." on the way to "1.5")
const NUM = /^[-+]?(\d[\d_]*)?(\.\d*)?([eE][-+]?\d+)?$/
const draft = ref(text.value)
const numberOk = ref(true)
watch(() => props.node.value, (v) => {
  if (props.node.type === 'number' && Number(draft.value.replace(/_/g, '')) !== v) { draft.value = text.value; numberOk.value = true }
})
function setNumber (v: string | number) {
  draft.value = String(v ?? '')
  const s = draft.value.trim()
  numberOk.value = s !== '' && /\d/.test(s) && NUM.test(s) && Number.isFinite(Number(s.replace(/_/g, '')))
  if (numberOk.value) ctx.set(props.node.path, Number(s.replace(/_/g, '')), s.endsWith('.') ? s + '0' : s)
}
</script>
