<template>
  <div class="grid gap-4 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
    <UCard :ui="{ body: 'p-2 sm:p-2' }">
      <div class="mb-2 flex items-center gap-1 text-xs">
        <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-home" @click="open('')" />
        <template v-for="(c, i) in crumbs" :key="i">/<UButton size="xs" color="neutral" variant="link" :label="c" @click="open(crumbs.slice(0, i + 1).join('/'))" /></template>
      </div>
      <div class="max-h-[65vh] overflow-auto">
        <button v-if="path" class="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-elevated" @click="up">
          <UIcon name="i-lucide-corner-left-up" /> ..
        </button>
        <button v-for="e in entries" :key="e.path" class="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-elevated" :class="file?.path === e.path ? 'bg-elevated' : ''" @click="e.type === 'dir' ? open(e.path) : edit(e)">
          <UIcon :name="e.type === 'dir' ? 'i-lucide-folder' : (e.editable ? 'i-lucide-file-text' : 'i-lucide-file')" class="shrink-0" :class="e.type === 'dir' ? 'text-primary' : 'text-muted'" />
          <span class="truncate">{{ e.name }}</span>
          <span v-if="e.type === 'file'" class="ml-auto shrink-0 text-xs text-muted">{{ fmtBytes(e.size) }}</span>
        </button>
      </div>
    </UCard>
    <UCard v-if="file">
      <template #header>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <code class="text-sm break-all">{{ file.path }}</code>
          <div class="flex gap-2">
            <UBadge v-if="dirty" color="warning" variant="subtle" :label="t('files.unsaved')" />
            <UButton size="sm" color="neutral" variant="soft" icon="i-lucide-download" :to="`/api/v1${api}/download?path=${encodeURIComponent(file.path)}`" external target="_blank" :aria-label="t('files.download')" />
            <UButton size="sm" icon="i-lucide-save" :label="t('common.save')" :disabled="!dirty" :loading="busy" @click="save" />
          </div>
        </div>
      </template>
      <textarea v-model="content" spellcheck="false" class="h-[60vh] w-full resize-y rounded border border-default bg-default p-2 font-mono text-xs leading-5 focus:outline-none focus:ring-2 focus:ring-primary" @keydown.ctrl.s.prevent="save" @keydown.meta.s.prevent="save" />
    </UCard>
    <UCard v-else-if="notEditable"><div class="text-sm text-muted">{{ t('files.notEditable') }}: {{ notEditable }}</div></UCard>
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{ id?: string; base?: string; start?: string; file?: string }>()
// API base: a server (/servers/<id>) or a template (/cloud/templates/<group>/<name>)
const api = computed(() => props.base || `/servers/${props.id}`)
const { t, fmtBytes } = useT()
const { get, put } = useApi()
const toast = useToast()
const path = ref(props.start || '')
const entries = ref<any[]>([])
const file = ref<{ path: string; content: string; mtime: string } | null>(null)
const content = ref('')
const busy = ref(false)
const notEditable = ref('')
const crumbs = computed(() => path.value ? path.value.split('/') : [])
const dirty = computed(() => file.value !== null && content.value !== file.value.content)
async function open (p: string) {
  const r = await get(`${api.value}/files`, { path: p })
  path.value = p
  entries.value = r.entries
}
function up () { open(crumbs.value.slice(0, -1).join('/')) }
async function edit (e: any) {
  if (!e.editable) { file.value = null; notEditable.value = e.name; return }
  if (dirty.value && !confirm(t('files.unsaved') + ' – ' + t('common.close') + '?')) return
  notEditable.value = ''
  file.value = await get(`${api.value}/file`, { path: e.path })
  content.value = file.value!.content
}
async function save () {
  if (!file.value || !dirty.value) return
  busy.value = true
  try {
    await put(`${api.value}/file`, { path: file.value.path, content: content.value, expectedMtime: file.value.mtime })
    toast.add({ title: t('files.saved'), color: 'success' })
    file.value = await get(`${api.value}/file`, { path: file.value.path })
    content.value = file.value!.content
  } catch {} finally { busy.value = false }
}
onMounted(async () => {
  if (!props.file) return open(path.value)
  // open a file directly (e.g. /servers/lobby?tab=files&path=plugins/MyPlugin/config.yml)
  await open(props.file.split('/').slice(0, -1).join('/'))
  const e = entries.value.find(x => x.path === props.file)
  if (e) await edit(e)
})
</script>
