<template>
  <div class="grid gap-4 lg:grid-cols-2">
    <UCard>
      <template #header><div class="font-semibold">{{ t('jvm.title') }}</div></template>
      <div v-if="jvm" class="space-y-3">
        <div class="grid grid-cols-2 gap-3">
          <UFormField :label="t('jvm.xms')"><UInput v-model="xms" placeholder="512M" /></UFormField>
          <UFormField :label="t('jvm.xmx')"><UInput v-model="xmx" placeholder="2G" /></UFormField>
        </div>
        <UFormField :label="t('jvm.flags')"><UTextarea v-model="flags" :rows="3" class="w-full font-mono" /></UFormField>
        <UFormField :label="t('jvm.line')"><code class="block break-all rounded bg-elevated p-2 text-xs">{{ jvm.line }}</code></UFormField>
        <UButton icon="i-lucide-save" :label="t('common.save')" :loading="busy" @click="saveJvm" />
      </div>
      <div v-else class="text-sm text-muted">start.sh {{ t('common.unknown') }}</div>
    </UCard>
    <UCard>
      <template #header><div class="font-semibold">{{ t('jvm.cpuTitle') }}</div></template>
      <div class="space-y-3">
        <UFormField :label="t('jvm.cpus')" :description="t('jvm.cpusHint') + ` (0–${info.cpuCount - 1})`"><UInput v-model="cpus" placeholder="0-3" /></UFormField>
        <UFormField :label="t('jvm.weight')"><UInput v-model.number="weight" type="number" :min="1" :max="10000" /></UFormField>
        <UFormField :label="t('jvm.memoryLow')"><UInput v-model="memoryLow" placeholder="1G" /></UFormField>
        <div class="text-xs text-muted">{{ t('jvm.now') }}: {{ t('jvm.cpus') }} {{ info.priorityNow?.cpus || '–' }} · weight {{ info.priorityNow?.weight || '–' }} · MemoryLow {{ info.priorityNow?.memoryLow || '–' }}</div>
        <div class="flex gap-2">
          <UButton icon="i-lucide-check" :label="t('jvm.apply')" :loading="busyP" @click="savePrio" />
          <UButton color="neutral" variant="soft" icon="i-lucide-gauge" :label="t('jvm.applyAll')" @click="applyAll" />
        </div>
      </div>
    </UCard>
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{ info: any }>()
const emit = defineEmits<{ changed: [] }>()
const { t } = useT()
const { put, post } = useApi()
const toast = useToast()
const jvm = computed(() => props.info.jvm)
const xms = ref(props.info.jvm?.xms || '')
const xmx = ref(props.info.jvm?.xmx || '')
const flags = ref((props.info.jvm?.flags || []).join(' '))
const cpus = ref(props.info.priority?.cpus || '')
const weight = ref(props.info.priority?.weight || 100)
const memoryLow = ref(props.info.priority?.memoryLow || '')
const busy = ref(false)
const busyP = ref(false)
async function saveJvm () {
  busy.value = true
  try {
    await put(`/servers/${props.info.id}/jvm`, { xms: xms.value || null, xmx: xmx.value || null, flags: flags.value.split(/\s+/).filter(Boolean) })
    toast.add({ title: t('common.saved'), description: t('common.restartRequired'), color: 'success' })
    emit('changed')
  } catch {} finally { busy.value = false }
}
async function savePrio () {
  busyP.value = true
  try {
    await put(`/servers/${props.info.id}/priority`, { cpus: cpus.value || undefined, weight: weight.value || undefined, memoryLow: memoryLow.value || undefined })
    toast.add({ title: t('common.saved'), color: 'success' })
    emit('changed')
  } catch {} finally { busyP.value = false }
}
async function applyAll () {
  const r = await post('/priority/apply').catch(() => null)
  if (r) toast.add({ title: t('common.done'), description: r.map((x: any) => `${x.name}: ${x.ok ? (x.cpus || '') + ' / ' + (x.weight || '') : x.message}`).join(' · '), color: 'success' })
}
</script>
