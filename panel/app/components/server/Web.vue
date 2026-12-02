<template>
  <div class="space-y-4">
    <UCard>
      <template #header><div class="font-semibold">{{ t('web.title') }}</div></template>
      <div v-if="d" class="space-y-3">
        <UAlert v-if="!d.enabled" color="warning" variant="subtle" icon="i-lucide-triangle-alert" :title="t('web.disabledAll')" />
        <div class="text-sm text-muted">{{ t('web.hint', { base }) }}</div>
        <div v-if="!d.publicUrl && !location?.port" class="text-xs text-muted">{{ t('web.hintNoPublic') }}</div>
        <div v-if="!d.known" class="text-sm text-warning">{{ t('web.unknown') }}</div>
        <div v-else-if="!d.running" class="text-sm text-muted">{{ t('web.notRunning') }}</div>
        <div v-else-if="!rows.length" class="text-sm text-muted">{{ t('web.none') }}</div>
        <div v-for="r in rows" :key="r.port" class="rounded-lg border border-default p-3 space-y-3">
          <div class="flex flex-wrap items-center gap-2">
            <span class="font-mono font-semibold">{{ r.port }}</span>
            <span class="text-xs text-muted">{{ t('web.address') }} {{ r.address }}</span>
            <UBadge :color="r.http ? 'success' : 'neutral'" variant="subtle" :label="r.http ? t('web.http') : t('web.noHttp')" />
            <UBadge v-if="r.from === 'task'" color="info" variant="subtle" :label="`${t('web.fromTask')} ${d.task}`" />
            <div class="ml-auto flex gap-2">
              <UButton v-if="r.auth !== 'off'" size="sm" color="neutral" variant="soft" icon="i-lucide-external-link" :label="t('web.open')" @click="openPage(r.port)" />
              <UButton v-if="r.auth !== 'off'" size="sm" color="neutral" variant="ghost" icon="i-lucide-app-window" :label="preview?.port === r.port ? t('web.hidePreview') : t('web.preview')" @click="togglePreview(r.port)" />
            </div>
          </div>
          <div class="text-xs break-all">
            <code class="select-all">{{ url(r.port) }}</code>
            <span v-if="d.taskPath && d.taskPath !== d.path" class="text-muted"> · {{ t('web.scopeTask', { task: d.task }) }}: <code class="select-all text-default">{{ url(r.port, true) }}</code></span>
          </div>
          <div class="grid gap-3 sm:grid-cols-3 items-start">
            <UFormField :label="t('web.access')" :help="t(`web.authHint.${edit[r.port]!.auth}`)">
              <USelect v-model="edit[r.port]!.auth" :items="authItems" class="w-full" />
            </UFormField>
            <UFormField v-if="d.task" :label="t('web.scope')">
              <USelect v-model="edit[r.port]!.for" :items="[{ label: t('web.scopeServer'), value: 'server' }, { label: t('web.scopeTask', { task: d.task }), value: 'task' }]" class="w-full" />
            </UFormField>
            <UFormField v-if="edit[r.port]!.auth === 'password'" :label="t('web.newPassword')" :hint="r.hasPassword ? t('web.passwordSet') : ''">
              <UInput v-model="edit[r.port]!.password" type="password" autocomplete="new-password" class="w-full" />
            </UFormField>
          </div>
          <div class="flex gap-2">
            <UButton size="sm" icon="i-lucide-save" :label="t('common.save')" :loading="busy === r.port" @click="save(r.port)" />
            <UButton v-if="r.from !== 'default'" size="sm" color="neutral" variant="ghost" icon="i-lucide-rotate-ccw" :label="t('web.reset')" @click="reset(r.port, r.from)" />
          </div>
          <iframe v-if="preview?.port === r.port" :src="preview.src" class="h-[70vh] w-full rounded border border-default bg-white" referrerpolicy="no-referrer" />
        </div>
        <div v-if="d.saved.length" class="space-y-1">
          <div class="text-xs text-muted">{{ t('web.saved') }}</div>
          <div v-for="x in d.saved" :key="`${x.from}-${x.port}`" class="flex items-center gap-2 text-sm">
            <span class="font-mono">{{ x.port }}</span>
            <UBadge color="neutral" variant="subtle" :label="t(`web.auth.${x.auth}`)" />
            <span v-if="x.from === 'task'" class="text-xs text-muted">{{ t('web.fromTask') }} {{ d.task }}</span>
            <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-rotate-ccw" :label="t('web.reset')" @click="reset(x.port, x.from)" />
          </div>
        </div>
      </div>
      <div v-else class="text-sm text-muted">{{ t('common.loading') }}</div>
    </UCard>
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{ id: string }>()
const { t } = useT()
const { get, put, post } = useApi()
const toast = useToast()
const d = ref<any>(null)
const edit = reactive<Record<number, { auth: string; for: string; password: string }>>({})
const busy = ref<number | null>(null)
const preview = ref<{ port: number; src: string } | null>(null)
const location = import.meta.client ? window.location : null
const authItems = computed(() => (['panel', 'password', 'public', 'off'] as const).map(v => ({ label: t(`web.auth.${v}`), value: v })))

const base = computed(() => {
  if (!d.value) return ''
  if (d.value.publicUrl) return d.value.publicUrl
  return location ? `${location.protocol}//${location.hostname}:${d.value.port}` : ''
})
function pathOf (port: number, task = false): string {
  return `${task && d.value.taskPath ? d.value.taskPath : d.value.path}${port}/`
}
function url (port: number, task = false): string {
  return base.value + pathOf(port, task)
}
// the web port never asks for the panel password: the panel hands it a one-time link
async function ticket (port: number): Promise<string> {
  const r = await post('/web/ticket', { to: pathOf(port) })
  return base.value + r.url
}
async function openPage (port: number) {
  const w = window.open('', '_blank') // now, while the click counts (popup blockers)
  try {
    const target = await ticket(port)
    if (w) { w.opener = null; w.location.href = target } else window.open(target, '_blank', 'noopener')
  } catch { w?.close() }
}
async function togglePreview (port: number) {
  if (preview.value?.port === port) { preview.value = null; return }
  try { preview.value = { port, src: await ticket(port) } } catch {}
}
const rows = computed(() => d.value?.ports || [])

function apply (v: any) {
  d.value = v
  for (const p of v.ports) {
    const cur = edit[p.port]
    edit[p.port] = { auth: p.auth, for: p.from === 'task' ? 'task' : 'server', password: cur?.password || '' }
  }
}
async function load () { try { apply(await get(`/servers/${props.id}/web`)) } catch {} }
onMounted(load)
const timer = setInterval(() => { if (busy.value === null) load() }, 10_000)
onBeforeUnmount(() => clearInterval(timer))

async function save (port: number) {
  const e = edit[port]!
  busy.value = port
  try {
    const v = await put(`/servers/${props.id}/web/${port}`, { auth: e.auth, for: e.for, password: e.auth === 'password' ? e.password : undefined })
    e.password = ''
    apply({ ...d.value, ...v })
    toast.add({ title: t('common.saved'), color: 'success' })
  } catch {} finally { busy.value = null }
}
async function reset (port: number, from: string) {
  try {
    apply({ ...d.value, ...(await put(`/servers/${props.id}/web/${port}`, { auth: 'default', for: from === 'task' ? 'task' : 'server' })) })
    toast.add({ title: t('common.saved'), color: 'success' })
  } catch {}
}
</script>
