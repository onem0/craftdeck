<template>
  <UModal v-model:open="open" :title="t('backups.restore.title', { s: label || source })" :ui="{ content: 'max-w-3xl' }">
    <template #body>
      <div class="space-y-4">
        <div class="flex items-center justify-between gap-2">
          <div class="font-medium">{{ t('backups.restore.choose') }}</div>
          <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-refresh-cw" :loading="loading" :label="t('backups.refresh')" @click="load(true)" />
        </div>
        <div v-if="!snaps.length" class="text-sm text-muted">{{ loading ? t('common.loading') : t('backups.restore.noBackups') }}</div>
        <div v-else class="max-h-56 divide-y divide-default overflow-auto rounded border border-default">
          <button v-for="s in snaps" :key="s.target + s.id" type="button" class="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-sm hover:bg-elevated" :class="sel && sel.id === s.id && sel.target === s.target ? 'bg-elevated' : ''" @click="choose(s)">
            <span class="flex items-center gap-2">
              <UIcon :name="sel && sel.id === s.id && sel.target === s.target ? 'i-lucide-circle-dot' : 'i-lucide-circle'" class="shrink-0 text-muted" />
              {{ fmtDate(s.time) }}
              <UBadge size="sm" color="neutral" variant="subtle" :label="s.kind === 'restic' ? t('backups.restore.incremental') : t('backups.restore.archive')" />
              <UBadge v-if="s.safety" size="sm" color="warning" variant="subtle" :label="t('backups.restore.safety')" />
            </span>
            <span class="text-xs text-muted">{{ targetName(s.target) }} · {{ fmtBytes(s.size) }}</span>
          </button>
        </div>

        <template v-if="sel && kind !== 'craftdeck' && kind !== 'luckperms'">
          <div class="font-medium">{{ t('backups.restore.what') }}</div>
          <URadioGroup v-model="scope" :items="[{ label: t('backups.restore.all'), value: 'all' }, { label: sel.kind === 'restic' ? t('backups.restore.browse') : t('backups.restore.archiveWhole'), value: 'some' }]" />
          <div v-if="!whole && sel.kind === 'restic'" class="rounded border border-default">
            <div class="flex flex-wrap items-center gap-1 border-b border-default px-2 py-1 text-xs">
              <UButton size="xs" color="neutral" variant="link" label="/" @click="cd('.')" />
              <template v-for="(part, i) in crumbs" :key="i"><span>/</span><UButton size="xs" color="neutral" variant="link" :label="part" @click="cd(crumbs.slice(0, i + 1).join('/'))" /></template>
              <span class="ml-auto text-muted">{{ t('backups.restore.selected', { n: picked.length }) }}</span>
            </div>
            <div class="max-h-64 divide-y divide-default overflow-auto">
              <div v-for="e in entries" :key="e.path" class="flex items-center gap-2 px-2 py-1 text-sm">
                <UCheckbox :model-value="picked.includes(e.path)" @update:model-value="(v: boolean | 'indeterminate') => pick(e.path, v === true)" />
                <UIcon :name="e.type === 'dir' ? 'i-lucide-folder' : 'i-lucide-file'" class="text-muted" />
                <button v-if="e.type === 'dir'" type="button" class="text-left hover:underline" @click="cd(e.path)">{{ e.name }}</button>
                <span v-else>{{ e.name }}</span>
                <span class="ml-auto text-xs text-muted">{{ e.type === 'dir' ? '' : fmtBytes(e.size) }}</span>
              </div>
              <div v-if="browsing" class="px-2 py-1 text-sm text-muted">{{ t('common.loading') }}</div>
            </div>
          </div>
          <UTextarea v-if="!whole && sel.kind === 'archive'" v-model="typed" :rows="3" class="w-full font-mono" placeholder="world&#10;plugins/LuckPerms" />
          <div class="text-xs text-muted">{{ t('backups.restore.replaces') }}</div>
        </template>
        <UAlert v-if="sel && kind === 'craftdeck'" color="warning" variant="subtle" icon="i-lucide-info" :description="t('backups.restore.craftdeckHint')" />
        <UAlert v-if="sel && kind === 'luckperms'" color="warning" variant="subtle" icon="i-lucide-info" :description="t('backups.restore.luckpermsHint')" />

        <div v-if="sel && kind === 'server'" class="space-y-2">
          <div class="text-sm text-muted">{{ t('backups.restore.stopFirst') }}</div>
          <div class="flex flex-wrap items-center gap-4">
            <UCheckbox v-model="opts.safety" :label="t('backups.restore.safetyFirst')" />
            <UCheckbox v-model="opts.start" :label="t('backups.restore.start')" />
            <UFormField :label="t('backups.restore.warn')" class="w-32"><UInput v-model.number="opts.warnSeconds" type="number" min="0" /></UFormField>
          </div>
        </div>
        <pre v-if="log.length" class="max-h-56 overflow-auto rounded bg-elevated p-2 text-xs whitespace-pre-wrap">{{ log.join('\n') }}</pre>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full flex-wrap justify-between gap-2">
        <UButton v-if="sel" color="neutral" variant="soft" icon="i-lucide-download" :label="!whole && picked.length === 1 ? t('backups.restore.downloadSel') : t('backups.restore.download')" :to="downloadUrl" external target="_blank" />
        <span v-else />
        <div class="flex gap-2">
          <UButton color="neutral" variant="ghost" :label="t('common.close')" @click="open = false" />
          <UButton color="warning" icon="i-lucide-history" :label="t('backups.restore.confirm')" :disabled="!sel || (!whole && sel.kind === 'restic' && !picked.length)" :loading="busy" @click="restore" />
        </div>
      </div>
    </template>
  </UModal>
</template>

<script setup lang="ts">
const props = defineProps<{ source: string; label?: string; targets: any[]; safetyEnabled?: boolean }>()
const emit = defineEmits<{ restored: [] }>()
const open = defineModel<boolean>('open', { default: false })
const { t, fmtDate, fmtBytes } = useT()
const { get, post, waitJob } = useApi()
const snaps = ref<any[]>([])
const sel = ref<any | null>(null)
const loading = ref(false)
const busy = ref(false)
const scope = ref<'all' | 'some'>('all')
const whole = computed(() => scope.value === 'all')
const typed = ref('')
const picked = ref<string[]>([])
const entries = ref<any[]>([])
const dir = ref('.')
const browsing = ref(false)
const log = ref<string[]>([])
const opts = reactive({ safety: true, start: false, warnSeconds: 30 })
const kind = computed(() => props.source.split(':')[0])
const crumbs = computed(() => (dir.value === '.' ? [] : dir.value.split('/')))
const targetName = (id: string) => props.targets?.find((x: any) => x.id === id)?.name || id

async function load (refresh = false) {
  loading.value = true
  try { snaps.value = await get('/backups/snapshots', { source: props.source, refresh: refresh ? 1 : undefined }) } catch {} finally { loading.value = false }
}
watch(open, (v) => {
  if (!v) return
  Object.assign(opts, { safety: props.safetyEnabled !== false, start: false, warnSeconds: 30 })
  sel.value = null; scope.value = 'all'; picked.value = []; typed.value = ''; log.value = []
  load()
})
function choose (s: any) { sel.value = s; picked.value = []; dir.value = '.'; entries.value = []; if (!whole.value && s.kind === 'restic') cd('.') }
watch(whole, (v) => { if (!v && sel.value?.kind === 'restic' && !entries.value.length) cd('.') })
async function cd (path: string) {
  if (!sel.value) return
  dir.value = path
  browsing.value = true
  try { entries.value = await get('/backups/files', { target: sel.value.target, snapshot: sel.value.id, path }) } catch { entries.value = [] } finally { browsing.value = false }
}
function pick (p: string, on: boolean) {
  // a folder covers what is inside it
  picked.value = on ? [...picked.value.filter(x => !x.startsWith(p + '/')), p] : picked.value.filter(x => x !== p)
}
const paths = computed(() => {
  if (whole.value || !sel.value) return ['.']
  if (sel.value.kind === 'archive') return typed.value.split('\n').map(x => x.trim()).filter(Boolean)
  return picked.value
})
const downloadUrl = computed(() => {
  if (!sel.value) return undefined
  const q = new URLSearchParams({ target: sel.value.target, snapshot: sel.value.id })
  if (!whole.value && picked.value.length === 1 && sel.value.kind === 'restic') q.set('path', picked.value[0]!)
  return `/api/v1/backups/download?${q}`
})

async function restore () {
  if (!sel.value) return
  const p = paths.value.length ? paths.value : ['.']
  if (!confirm(t('backups.restore.confirmText', { s: props.label || props.source, d: fmtDate(sel.value.time) }))) return
  busy.value = true
  log.value = []
  try {
    const job = await post('/backups/restore', { target: sel.value.target, snapshot: sel.value.id, paths: p, safety: opts.safety, start: opts.start, warnSeconds: opts.warnSeconds })
    const j = await waitJob(job, lines => log.value.push(...lines))
    if (j.state === 'done') emit('restored')
  } catch {} finally { busy.value = false }
}
</script>
