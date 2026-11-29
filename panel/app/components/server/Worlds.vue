<template>
  <div v-if="data" class="space-y-4">
    <UCard>
      <template #header><div class="font-semibold">{{ t('worlds.dimensions') }} · {{ t('worlds.level') }}: <code>{{ data.levelName }}</code></div></template>
      <div class="grid gap-3 md:grid-cols-3">
        <div v-for="d in data.dimensions" :key="d.key" class="rounded border border-default p-3">
          <div class="font-medium">{{ d.key.replace('minecraft:', '') }} <span class="text-xs text-muted">({{ d.bukkitName }})</span></div>
          <div class="text-sm text-muted">{{ t('worlds.size') }}: {{ d.exists ? fmtBytes(d.sizeBytes) : '–' }}</div>
        </div>
      </div>
    </UCard>

    <UCard>
      <template #header>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="font-semibold">{{ t('worlds.gamerules') }} · {{ t('worlds.border') }} · {{ t('worlds.time') }}/{{ t('worlds.weather') }}</div>
          <div class="flex gap-2">
            <USelect v-model="dim" :items="dims" class="w-48" />
            <UButton size="sm" color="neutral" variant="soft" :label="t('worlds.loadRules')" :disabled="!data.running" :loading="loadingRules" @click="loadRules" />
          </div>
        </div>
      </template>
      <div class="grid gap-4 lg:grid-cols-2">
        <div class="divide-y divide-default">
          <div v-for="(v, k) in rules" :key="k" class="flex items-center justify-between gap-2 py-1.5">
            <code class="text-sm">{{ k }}</code>
            <USwitch v-if="v === 'true' || v === 'false'" :model-value="v === 'true'" @update:model-value="(x: boolean) => setRule(String(k), String(x))" />
            <UInput v-else :model-value="v" class="w-28" @change="(e: Event) => setRule(String(k), (e.target as HTMLInputElement).value)" />
          </div>
        </div>
        <div class="space-y-3">
          <div class="flex items-end gap-2">
            <UFormField :label="t('worlds.borderSize') + (border ? ` (${border})` : '')"><UInput v-model.number="borderSize" type="number" /></UFormField>
            <UButton :label="t('common.save')" :disabled="!data.running || !borderSize" @click="setBorder" />
          </div>
          <div class="flex flex-wrap gap-2">
            <UButton v-for="tm in ['day', 'noon', 'night']" :key="tm" size="sm" color="neutral" variant="soft" :label="tm" :disabled="!data.running" @click="timeWeather({ time: tm })" />
            <UButton v-for="w in ['clear', 'rain', 'thunder']" :key="w" size="sm" color="neutral" variant="soft" :label="w" :disabled="!data.running" @click="timeWeather({ weather: w })" />
          </div>
          <pre v-if="output" class="rounded bg-elevated p-2 text-xs whitespace-pre-wrap">{{ output }}</pre>
        </div>
      </div>
    </UCard>

    <UCard>
      <template #header><div class="font-semibold">{{ t('worlds.folders') }}</div></template>
      <div class="divide-y divide-default">
        <div v-for="f in data.folders" :key="f.name" class="flex flex-wrap items-center justify-between gap-2 py-2">
          <div><code>{{ f.name }}</code> <UBadge v-if="f.active" size="sm" color="success" variant="subtle" :label="t('worlds.level')" /> <span class="text-xs text-muted">{{ fmtBytes(f.sizeBytes) }}</span></div>
          <div v-if="!f.active && !f.archived" class="flex gap-1">
            <UButton size="xs" color="neutral" variant="soft" :label="t('worlds.switch')" :disabled="data.running" @click="switchWorld(f.name)" />
            <UButton size="xs" color="neutral" variant="soft" :label="t('worlds.archive')" :disabled="data.running" @click="archive(f.name)" />
          </div>
        </div>
      </div>
      <USeparator class="my-3" />
      <div class="font-medium mb-2">{{ t('worlds.newWorld') }}</div>
      <div class="grid gap-2 sm:grid-cols-2">
        <UFormField :label="t('worlds.worldName')"><UInput v-model="nw.name" placeholder="world2" /></UFormField>
        <UFormField :label="t('worlds.seed')"><UInput v-model="nw.seed" /></UFormField>
        <UFormField :label="t('worlds.type')"><USelect v-model="nw.type" :items="['minecraft:normal', 'minecraft:flat', 'minecraft:large_biomes', 'minecraft:amplified']" /></UFormField>
        <UFormField :label="t('worlds.generator')"><UInput v-model="nw.generatorSettings" placeholder="{}" /></UFormField>
      </div>
      <UCheckbox v-model="nw.archiveOld" class="mt-2" :label="t('worlds.archiveOld')" />
      <div class="mt-2 flex items-center gap-2">
        <UButton :label="t('common.create')" icon="i-lucide-plus" :disabled="data.running || !nw.name" @click="createWorld" />
        <span v-if="data.running" class="text-xs text-muted">{{ t('worlds.mustStop') }}</span>
      </div>
    </UCard>
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{ id: string }>()
const { t, fmtBytes } = useT()
const { get, post, put } = useApi()
const toast = useToast()
const { data, refresh } = useLoad<any>(() => `/servers/${props.id}/worlds`, 15000)
const dims = ['minecraft:overworld', 'minecraft:the_nether', 'minecraft:the_end']
const dim = ref('minecraft:overworld')
const rules = ref<Record<string, string>>({})
const loadingRules = ref(false)
const border = ref<number | null>(null)
const borderSize = ref<number | null>(null)
const output = ref('')
const nw = reactive({ name: '', seed: '', type: 'minecraft:normal', generatorSettings: '', archiveOld: false })
async function loadRules () {
  loadingRules.value = true
  try {
    rules.value = await get(`/servers/${props.id}/worlds/gamerules`, { dim: dim.value })
    border.value = (await get(`/servers/${props.id}/worlds/border`, { dim: dim.value })).size
  } catch {} finally { loadingRules.value = false }
}
async function setRule (rule: string, value: string) {
  try { output.value = (await put(`/servers/${props.id}/worlds/gamerule`, { dim: dim.value, rule, value })).output; rules.value[rule] = value } catch {}
}
async function setBorder () { try { output.value = (await put(`/servers/${props.id}/worlds/border`, { dim: dim.value, size: borderSize.value })).output.join('\n'); await loadRules() } catch {} }
async function timeWeather (o: any) { try { output.value = (await post(`/servers/${props.id}/worlds/time-weather`, { dim: dim.value, ...o })).output.join('\n') } catch {} }
async function switchWorld (name: string) { try { await post(`/servers/${props.id}/worlds/switch`, { name }); toast.add({ title: t('common.saved'), description: t('common.restartRequired'), color: 'success' }); await refresh() } catch {} }
async function archive (name: string) { if (!confirm(`${t('worlds.archive')}: ${name}?`)) return; try { await post(`/servers/${props.id}/worlds/archive`, { name }); await refresh() } catch {} }
async function createWorld () {
  try {
    const r = await post(`/servers/${props.id}/worlds/new`, { ...nw, generatorSettings: nw.generatorSettings || undefined, seed: nw.seed || undefined })
    toast.add({ title: t('common.saved'), description: (r.archived ? `archived: ${r.archived} · ` : '') + t('common.restartRequired'), color: 'success' })
    await refresh()
  } catch {}
}
</script>
