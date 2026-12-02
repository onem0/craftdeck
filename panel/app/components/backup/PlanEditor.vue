<template>
  <UModal v-model:open="open" :title="plan ? `${t('backups.edit')}: ${plan.name}` : t('backups.newPlan')" :ui="{ content: 'max-w-3xl' }">
    <template #body>
      <div class="space-y-5">
        <UFormField :label="t('backups.plan.name')"><UInput v-model="form.name" class="w-full" placeholder="Nightly" /></UFormField>

        <div>
          <div class="mb-1 font-medium">{{ t('backups.plan.sources') }}</div>
          <div class="grid gap-x-4 gap-y-1 sm:grid-cols-2">
            <div class="text-xs uppercase text-muted sm:col-span-2">{{ t('backups.sources.servers') }}</div>
            <UCheckbox v-for="s in staticServers" :key="s.id" :model-value="form.sources.includes(`server:${s.id}`)" :label="s.name === s.id ? s.id : `${s.name} (${s.id})`" :description="s.node !== 'local' ? `${t('cloud.node')} ${s.node}` : undefined" @update:model-value="(v: boolean | 'indeterminate') => toggleSource(`server:${s.id}`, v === true)" />
            <div v-if="dynamicCount" class="text-xs text-muted sm:col-span-2">{{ t('backups.sources.dynamic') }}</div>
            <div class="mt-2 text-xs uppercase text-muted sm:col-span-2">{{ t('backups.sources.templates') }}</div>
            <UCheckbox :model-value="form.sources.includes('templates')" :label="t('backups.sources.allTemplates')" @update:model-value="(v: boolean | 'indeterminate') => toggleSource('templates', v === true)" />
            <template v-if="!form.sources.includes('templates')">
              <UCheckbox v-for="r in overview?.templates || []" :key="r" :model-value="form.sources.includes(`template:${r}`)" :label="r" @update:model-value="(v: boolean | 'indeterminate') => toggleSource(`template:${r}`, v === true)" />
            </template>
            <div class="mt-2 text-xs uppercase text-muted sm:col-span-2">craftdeck</div>
            <UCheckbox :model-value="form.sources.includes('craftdeck')" :label="t('backups.sources.craftdeck')" :description="t('backups.sources.craftdeckHint')" @update:model-value="(v: boolean | 'indeterminate') => toggleSource('craftdeck', v === true)" />
            <UCheckbox v-if="overview?.permissions || form.sources.includes('luckperms')" :model-value="form.sources.includes('luckperms')" :label="t('backups.sources.luckperms')" :description="t('backups.sources.luckpermsHint')" @update:model-value="(v: boolean | 'indeterminate') => toggleSource('luckperms', v === true)" />
          </div>
        </div>

        <div v-if="form.sources.some((s: string) => s.startsWith('server:') || s.startsWith('template:') || s === 'templates')">
          <div class="mb-1 font-medium">{{ t('backups.plan.what') }}</div>
          <URadioGroup v-model="form.preset" orientation="horizontal" :items="presets" class="mb-2" />
          <div class="grid gap-3 sm:grid-cols-2">
            <UFormField v-if="form.preset === 'custom'" :label="t('backups.plan.include')" :description="t('backups.plan.includeHint')">
              <UTextarea v-model="form.include" :rows="4" autoresize class="w-full font-mono" placeholder="@worlds&#10;plugins/**/*.yml" />
            </UFormField>
            <UFormField :label="t('backups.plan.exclude')" :description="t('backups.plan.excludeHint')" :class="form.preset === 'custom' ? '' : 'sm:col-span-2'">
              <UTextarea v-model="form.exclude" :rows="4" autoresize class="w-full font-mono text-xs" />
              <UButton size="xs" color="neutral" variant="link" :label="t('backups.plan.resetExcludes')" class="px-0" @click="form.exclude = defaultExcludes.join('\n')" />
            </UFormField>
          </div>
        </div>

        <div>
          <div class="mb-1 font-medium">{{ t('backups.plan.targets') }}</div>
          <div v-if="!overview?.targets?.length" class="text-sm text-muted">{{ t('backups.noTargets') }}</div>
          <div class="grid gap-1 sm:grid-cols-2">
            <UCheckbox v-for="tg in overview?.targets || []" :key="tg.id" :model-value="form.targets.includes(tg.id)" :disabled="!form.targets.includes(tg.id) && form.targets.length >= 3" :label="tg.name" :description="tg.auto ? t('backups.target.auto') : tg.typeLabel" @update:model-value="(v: boolean | 'indeterminate') => toggleTarget(tg.id, v === true)" />
          </div>
        </div>

        <div>
          <div class="mb-1 font-medium">{{ t('backups.plan.mode') }}</div>
          <URadioGroup v-model="form.mode" :items="[{ label: t('backups.plan.incremental'), description: t('backups.plan.incrementalHint'), value: 'incremental' }, { label: t('backups.plan.archive'), description: t('backups.plan.archiveHint'), value: 'archive' }]" />
          <div v-if="form.mode === 'archive'" class="mt-2 flex flex-wrap items-center gap-2">
            <span class="text-sm">{{ t('backups.plan.compression') }}</span>
            <USelect v-model="form.compression" :items="[{ label: t('backups.plan.gzip'), value: 'gzip' }, { label: t('backups.plan.zstd'), value: 'zstd' }]" class="w-56" />
          </div>
          <UAlert v-if="form.mode === 'archive' && form.sources.includes('craftdeck')" class="mt-2" color="warning" variant="subtle" icon="i-lucide-triangle-alert" :description="t('backups.plan.archiveSecrets')" />
        </div>

        <div>
          <div class="mb-1 font-medium">{{ t('backups.plan.schedule') }}</div>
          <div class="flex flex-wrap items-center gap-2">
            <USelect v-model="form.sched.kind" :items="schedules" class="w-72" />
            <template v-if="form.sched.kind === 'weekly'"><USelect v-model="form.sched.weekday" :items="weekdays" class="w-36" /></template>
            <template v-if="form.sched.kind === 'daily' || form.sched.kind === 'weekly'"><span class="text-sm">{{ t('backups.plan.at') }}</span><UInput v-model="form.sched.time" type="time" class="w-32" /></template>
            <UInput v-if="form.sched.kind === 'cron'" v-model="form.sched.cron" class="w-48 font-mono" placeholder="0 3 * * *" />
          </div>
          <div v-if="form.sched.kind === 'cron'" class="mt-1 text-xs text-muted">{{ t('backups.plan.cronHint') }} · {{ t('settings.timezone') }}: {{ overview?.timezone }}</div>
        </div>

        <div>
          <div class="mb-1 font-medium">{{ t('backups.plan.retention') }}</div>
          <div class="mb-2 text-xs text-muted">{{ t('backups.plan.retentionHint') }}</div>
          <div class="grid grid-cols-3 gap-2 sm:grid-cols-6">
            <UFormField v-for="k in keepKeys" :key="k" :label="t(`backups.plan.keep.${k}`)"><UInput v-model.number="form.retention[k]" type="number" min="0" max="1000" /></UFormField>
          </div>
          <div class="mt-2 flex flex-wrap items-center gap-3 text-sm">
            <UButton size="xs" color="neutral" variant="soft" :label="t('backups.plan.gfsPreset')" @click="Object.assign(form.retention, { last: 0, hourly: 0, daily: 7, weekly: 4, monthly: 12, yearly: 3 })" />
            <span v-if="preview" class="text-muted">{{ preview.all ? t('backups.plan.keepsAll') : t('backups.plan.keepsAbout', { n: preview.keep, d: fmtDate(preview.oldest, false) }) }}</span>
          </div>
        </div>

        <UFormField v-if="form.sources.some((s: string) => s.startsWith('server:'))" :label="t('backups.plan.consistency')">
          <URadioGroup v-model="form.consistency" :items="[{ label: t('backups.plan.save'), value: 'save' }, { label: t('backups.plan.stop'), value: 'stop' }]" />
        </UFormField>
        <USwitch v-model="form.enabled" :label="t('backups.plan.enabled')" />
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" :label="t('common.cancel')" @click="open = false" />
        <UButton :label="t('common.save')" :loading="busy" @click="save" />
      </div>
    </template>
  </UModal>
</template>

<script setup lang="ts">
const props = defineProps<{ plan: any | null; overview: any; defaultExcludes: string[]; presetSources?: string[] }>()
const emit = defineEmits<{ saved: [plan: any] }>()
const open = defineModel<boolean>('open', { default: false })
const { t, fmtDate } = useT()
const { post, put } = useApi()
const toast = useToast()
const busy = ref(false)
const keepKeys = ['last', 'hourly', 'daily', 'weekly', 'monthly', 'yearly'] as const
const PRESETS: Record<string, string[]> = { all: [], worlds: ['@worlds'], play: ['@worlds', '@plugins', '@configs'], configs: ['@configs'] }

const staticServers = computed(() => (props.overview?.servers || []).filter((s: any) => !s.dynamic))
const dynamicCount = computed(() => (props.overview?.servers || []).filter((s: any) => s.dynamic).length)
const presets = computed(() => ['all', 'worlds', 'play', 'configs', 'custom'].map(v => ({ label: t(`backups.plan.presets.${v}`), value: v })))
const schedules = computed(() => ['manual', 'hourly', 'six', 'daily', 'weekly', 'cron'].map(v => ({ label: t(`backups.plan.schedules.${v}`), value: v })))
const weekdays = computed(() => [1, 2, 3, 4, 5, 6, 0].map(d => ({ label: new Date(2024, 0, 7 + d).toLocaleDateString(undefined, { weekday: 'long' }), value: String(d) })))

const blank = () => ({ name: '', enabled: true, sources: [] as string[], preset: 'all', include: '', exclude: props.defaultExcludes.join('\n'), mode: 'incremental', compression: 'gzip', targets: [] as string[], sched: { kind: 'daily', time: '03:00', weekday: '0', cron: '' }, retention: { last: 0, hourly: 0, daily: 7, weekly: 4, monthly: 12, yearly: 3 } as Record<string, number>, consistency: 'save' })
const form = reactive<any>(blank())

function scheduleFrom (s: { cron: string } | null) {
  if (!s) return { kind: 'manual', time: '03:00', weekday: '0', cron: '' }
  const c = s.cron.trim()
  const pad = (n: string) => n.padStart(2, '0')
  if (c === '0 * * * *') return { kind: 'hourly', time: '03:00', weekday: '0', cron: c }
  if (c === '0 */6 * * *') return { kind: 'six', time: '03:00', weekday: '0', cron: c }
  let m = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(c)
  if (m) return { kind: 'daily', time: `${pad(m[2]!)}:${pad(m[1]!)}`, weekday: '0', cron: c }
  m = /^(\d{1,2}) (\d{1,2}) \* \* ([0-6])$/.exec(c)
  if (m) return { kind: 'weekly', time: `${pad(m[2]!)}:${pad(m[1]!)}`, weekday: m[3]!, cron: c }
  return { kind: 'cron', time: '03:00', weekday: '0', cron: c }
}
function cronOf (): string | null {
  const s = form.sched
  const [h, m] = String(s.time || '03:00').split(':').map(Number)
  switch (s.kind) {
    case 'manual': return null
    case 'hourly': return '0 * * * *'
    case 'six': return '0 */6 * * *'
    case 'daily': return `${m || 0} ${h || 0} * * *`
    case 'weekly': return `${m || 0} ${h || 0} * * ${s.weekday}`
    default: return String(s.cron || '').trim() || null
  }
}

watch(open, (v) => {
  if (!v) return
  const p = props.plan
  Object.assign(form, blank())
  if (p) {
    const inc = (p.include || []) as string[]
    const preset = Object.entries(PRESETS).find(([, l]) => l.length === inc.length && l.every(x => inc.includes(x)))?.[0] || 'custom'
    Object.assign(form, { name: p.name, enabled: p.enabled, sources: [...p.sources], preset, include: inc.join('\n'), exclude: (p.exclude || []).join('\n'), mode: p.mode, compression: p.compression, targets: [...p.targets], sched: scheduleFrom(p.schedule), retention: { ...p.retention }, consistency: p.consistency })
  } else {
    if (props.presetSources?.length) form.sources = [...props.presetSources]
    const real = (props.overview?.targets || []).filter((x: any) => !x.auto)
    if (real.length === 1) form.targets = [real[0].id]
  }
})

function toggleSource (s: string, on: boolean) {
  form.sources = on ? [...new Set([...form.sources, s])] : form.sources.filter((x: string) => x !== s)
  if (s === 'templates' && on) form.sources = form.sources.filter((x: string) => !x.startsWith('template:'))
}
function toggleTarget (id: string, on: boolean) {
  form.targets = on ? [...new Set([...form.targets, id])].slice(0, 3) : form.targets.filter((x: string) => x !== id)
}

const preview = ref<{ keep: number; oldest: string | null; all?: boolean } | null>(null)
let timer: ReturnType<typeof setTimeout> | null = null
watch(() => [JSON.stringify(form.retention), JSON.stringify(form.sched), open.value], () => {
  if (timer) clearTimeout(timer)
  timer = setTimeout(async () => {
    if (!open.value) return
    const all = keepKeys.every(k => !Number(form.retention[k]))
    try { preview.value = { ...(await post('/backups/retention-preview', { retention: form.retention, cron: cronOf() || '0 3 * * *' })), all } } catch { preview.value = null }
  }, 400)
})

const lines = (s: string) => String(s || '').split('\n').map(x => x.trim()).filter(Boolean)

async function save () {
  if (!form.sources.length) { toast.add({ title: t('backups.plan.sourcesRequired'), color: 'warning' }); return }
  if (!form.targets.length) { toast.add({ title: t('backups.plan.targetsRequired'), color: 'warning' }); return }
  const cron = cronOf()
  const body = {
    name: form.name || 'Backup',
    enabled: form.enabled,
    sources: form.sources,
    include: form.preset === 'custom' ? lines(form.include) : PRESETS[form.preset],
    // a new plan with an empty list (the defaults were not loaded yet): the server's defaults
    exclude: lines(form.exclude).length || props.plan ? lines(form.exclude) : undefined,
    mode: form.mode,
    compression: form.compression,
    targets: form.targets,
    schedule: cron ? { cron } : null,
    retention: Object.fromEntries(keepKeys.map(k => [k, Number(form.retention[k]) || 0])),
    consistency: form.consistency
  }
  busy.value = true
  try {
    const r = props.plan ? await put(`/backups/plans/${props.plan.id}`, body) : await post('/backups/plans', body)
    open.value = false
    emit('saved', r)
  } catch {} finally { busy.value = false }
}
</script>
