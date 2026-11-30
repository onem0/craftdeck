<template>
  <div class="grid gap-4 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
    <UCard :ui="{ body: 'p-2 sm:p-2' }" class="relative" @dragenter="onDragEnter" @dragover.prevent @dragleave="onDragLeave" @drop.prevent="onDrop">
      <div class="mb-1 flex flex-wrap items-center gap-1 text-xs">
        <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-home" :aria-label="t('files.root')" @click="open('')" />
        <template v-for="(c, i) in crumbs" :key="i">/<UButton size="xs" color="neutral" variant="link" :label="c" @click="open(crumbs.slice(0, i + 1).join('/'))" /></template>
      </div>
      <div class="mb-2 flex flex-wrap items-center gap-0.5 border-b border-default pb-2">
        <UCheckbox v-if="entries.length" :model-value="allState" class="px-1" :aria-label="t('files.selectAll')" :title="t('files.selectAll')" @update:model-value="selectAll" />
        <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-folder-plus" :title="t('files.newFolder')" :aria-label="t('files.newFolder')" @click="ask('mkdir')" />
        <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-file-plus" :title="t('files.newFile')" :aria-label="t('files.newFile')" @click="ask('newfile')" />
        <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-upload" :title="t('files.upload')" :aria-label="t('files.upload')" :disabled="!!progress" @click="filesInput?.click()" />
        <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-folder-up" :title="t('files.uploadFolder')" :aria-label="t('files.uploadFolder')" :disabled="!!progress" @click="folderInput?.click()" />
        <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-refresh-cw" :title="t('files.refresh')" :aria-label="t('files.refresh')" @click="open(path)" />
        <div class="flex-1" />
        <template v-if="selected.size">
          <span class="text-xs text-muted">{{ t('files.selected', { n: selected.size }) }}</span>
          <UButton size="xs" color="error" variant="soft" icon="i-lucide-trash-2" :aria-label="t('files.delete')" :title="t('files.delete')" @click="remove([...selected])" />
        </template>
      </div>
      <input ref="filesInput" type="file" multiple class="hidden" @change="onPick">
      <input ref="folderInput" type="file" webkitdirectory multiple class="hidden" @change="onPick">
      <div v-if="progress" class="mb-2 space-y-1 px-1">
        <div class="truncate text-xs text-muted">{{ progress.label }}</div>
        <UProgress :model-value="progress.pct" size="xs" />
      </div>
      <div class="max-h-[65vh] overflow-auto">
        <button v-if="path" class="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-elevated" @click="up">
          <UIcon name="i-lucide-corner-left-up" /> ..
        </button>
        <div v-for="e in entries" :key="e.path" class="group flex items-center gap-1 rounded pl-1 hover:bg-elevated" :class="file?.path === e.path ? 'bg-elevated' : ''">
          <UCheckbox :model-value="selected.has(e.path)" :aria-label="e.name" :class="selected.size ? '' : 'sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100'" @update:model-value="toggleSel(e.path)" />
          <button class="flex min-w-0 flex-1 items-center gap-2 py-1 pl-1 text-left text-sm" @click="e.type === 'dir' ? open(e.path) : edit(e)">
            <UIcon :name="e.type === 'dir' ? 'i-lucide-folder' : (e.editable ? 'i-lucide-file-text' : 'i-lucide-file')" class="shrink-0" :class="e.type === 'dir' ? 'text-primary' : 'text-muted'" />
            <span class="truncate">{{ e.name }}</span>
            <span v-if="e.type === 'file'" class="ml-auto shrink-0 text-xs text-muted">{{ fmtBytes(e.size) }}</span>
          </button>
          <UDropdownMenu :items="menu(e)" :content="{ align: 'end' }">
            <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-ellipsis-vertical" :aria-label="t('common.actions')" class="sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100 data-[state=open]:opacity-100" />
          </UDropdownMenu>
        </div>
        <div v-if="loaded && !entries.length" class="px-2 py-6 text-center text-xs text-muted">{{ t('files.empty') }}</div>
      </div>
      <div v-if="dragging" class="pointer-events-none absolute inset-0 flex items-center justify-center rounded-lg border-2 border-dashed border-primary bg-default/85 p-4 text-center text-sm">
        {{ t('files.dropHere', { path: path ? '/' + path : t('files.root') }) }}
      </div>
    </UCard>
    <UCard v-if="file">
      <template #header>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <code class="text-sm break-all">{{ file.path }}</code>
          <div class="flex flex-wrap items-center gap-2">
            <USwitch v-if="isYaml" v-model="visual" size="sm" :label="t('files.yamlEditor')" />
            <UBadge v-if="dirty" color="warning" variant="subtle" :label="t('files.unsaved')" />
            <UButton v-if="dirty" size="sm" color="neutral" variant="ghost" icon="i-lucide-rotate-ccw" :title="t('files.discard')" :aria-label="t('files.discard')" @click="content = file.content" />
            <UButton size="sm" color="neutral" variant="soft" icon="i-lucide-download" :to="downloadUrl(file.path)" external target="_blank" :aria-label="t('files.download')" />
            <UButton size="sm" icon="i-lucide-save" :label="t('common.save')" :disabled="!dirty" :loading="busy" @click="save" />
          </div>
        </div>
      </template>
      <div @keydown.ctrl.s.prevent="save" @keydown.meta.s.prevent="save">
        <!-- kept alive: open sections and undo survive switching to text and back -->
        <KeepAlive :max="1">
          <YamlEditor v-if="isYaml && visual" :key="file.path" v-model="content" :baseline="file.content" @text="forceText = true" />
        </KeepAlive>
        <textarea v-if="!(isYaml && visual)" v-model="content" spellcheck="false" class="h-[60vh] w-full resize-y rounded border border-default bg-default p-2 font-mono text-xs leading-5 focus:outline-none focus:ring-2 focus:ring-primary" />
      </div>
    </UCard>
    <UCard v-else-if="notEditable"><div class="text-sm text-muted">{{ t('files.notEditable') }}: {{ notEditable }}</div></UCard>

    <UModal v-model:open="dialog.open" :title="dialog.title" :description="dialog.kind === 'newfile' ? t('files.newFileHint') : undefined">
      <template #body>
        <form @submit.prevent="confirmDialog">
          <UInput ref="dialogInput" v-model="dialog.value" class="w-full font-mono" :placeholder="t('files.name')" />
        </form>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="ghost" :label="t('common.cancel')" @click="dialog.open = false" />
          <UButton :label="dialog.kind === 'rename' ? t('files.rename') : t('common.create')" :disabled="!dialog.value.trim()" :loading="dialog.busy" @click="confirmDialog" />
        </div>
      </template>
    </UModal>
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{ id?: string; base?: string; start?: string; file?: string }>()
// API base: a server (/servers/<id>) or a template (/cloud/templates/<group>/<name>)
const api = computed(() => props.base || `/servers/${props.id}`)
const { t, fmtBytes } = useT()
const { get, put, post, upload } = useApi()
const toast = useToast()
const path = ref(props.start || '')
const entries = ref<any[]>([])
const loaded = ref(false)
const file = ref<{ path: string; content: string; mtime: string } | null>(null)
const content = ref('')
const busy = ref(false)
const notEditable = ref('')
const crumbs = computed(() => path.value ? path.value.split('/') : [])
const dirty = computed(() => file.value !== null && content.value !== file.value.content)
const downloadUrl = (p: string) => `/api/v1${api.value}/download?path=${encodeURIComponent(p)}`

// ---------------------------------------------------------------- YAML editor or text (the choice is kept in the browser)
const YAML_PREF = 'craftdeck-yaml-editor'
const visualPref = ref(localStorage.getItem(YAML_PREF) !== 'text')
const forceText = ref(false) // this file cannot be shown in the YAML editor (syntax error)
const isYaml = computed(() => !!file.value && /\.ya?ml$/i.test(file.value.path))
const visual = computed({
  get: () => visualPref.value && !forceText.value,
  set: (v: boolean) => { forceText.value = false; visualPref.value = v; localStorage.setItem(YAML_PREF, v ? 'visual' : 'text') }
})

// ---------------------------------------------------------------- browsing and editing
async function open (p: string) {
  const r = await get(`${api.value}/files`, { path: p })
  if (p !== path.value) selected.clear()
  path.value = p
  entries.value = r.entries
  loaded.value = true
  for (const s of [...selected]) if (!r.entries.some((e: any) => e.path === s)) selected.delete(s)
}
function up () { open(crumbs.value.slice(0, -1).join('/')) }
async function edit (e: any) {
  if (dirty.value && !confirm(t('files.unsaved') + ' – ' + t('common.close') + '?')) return
  if (!e.editable) { file.value = null; notEditable.value = e.name; return }
  notEditable.value = ''
  forceText.value = false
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
/** Closes the editor when its file was deleted or moved (asks first when it has changes). */
function closeIfAffected (paths: string[]): boolean {
  const f = file.value?.path
  if (!f || !paths.some(p => f === p || f.startsWith(p + '/'))) return true
  if (dirty.value && !confirm(t('files.unsaved') + ' – ' + t('common.close') + '?')) return false
  file.value = null
  return true
}
onMounted(async () => {
  if (!props.file) return open(path.value)
  // open a file directly (e.g. /servers/lobby?tab=files&path=plugins/MyPlugin/config.yml)
  await open(props.file.split('/').slice(0, -1).join('/'))
  const e = entries.value.find(x => x.path === props.file)
  if (e) await edit(e)
})

// ---------------------------------------------------------------- selection, delete
const selected = reactive(new Set<string>())
function toggleSel (p: string) { if (selected.has(p)) selected.delete(p); else selected.add(p) }
const allState = computed(() => !selected.size ? false : selected.size === entries.value.length ? true : 'indeterminate')
function selectAll (v: boolean | 'indeterminate') {
  selected.clear()
  if (v === true) entries.value.forEach(e => selected.add(e.path))
}
async function remove (paths: string[]) {
  if (!paths.length || !confirm(t('files.deleteConfirm', { n: paths.length }))) return
  if (!closeIfAffected(paths)) return
  let n = 0
  for (const p of paths) {
    try { await post(`${api.value}/delete`, { path: p }); n++; selected.delete(p) } catch { break }
  }
  if (n) toast.add({ title: t('files.deleted', { n }), color: 'success', icon: 'i-lucide-trash-2' })
  await open(path.value)
}

function menu (e: any) {
  return [[
    { label: t('files.rename'), icon: 'i-lucide-pencil', onSelect: () => ask('rename', e) },
    { label: t('files.download') + (e.type === 'dir' ? ' (ZIP)' : ''), icon: 'i-lucide-download', onSelect: () => download(e.path) }
  ], [
    { label: t('files.delete'), icon: 'i-lucide-trash-2', color: 'error' as const, onSelect: () => remove([e.path]) }
  ]]
}
function download (p: string) {
  const a = document.createElement('a')
  a.href = downloadUrl(p)
  a.download = ''
  a.click()
}

// ---------------------------------------------------------------- new folder, new file, rename
const dialog = reactive({ open: false, kind: 'mkdir' as 'mkdir' | 'newfile' | 'rename', title: '', value: '', entry: null as any, busy: false })
const dialogInput = ref<any>(null)
async function ask (kind: 'mkdir' | 'newfile' | 'rename', entry?: any) {
  Object.assign(dialog, { open: true, kind, entry: entry || null, value: entry?.name || '', busy: false, title: kind === 'mkdir' ? t('files.newFolder') : kind === 'newfile' ? t('files.newFile') : `${t('files.rename')}: ${entry.name}` })
  await nextTick()
  setTimeout(() => { const el = dialogInput.value?.inputRef; el?.focus(); if (kind === 'rename' && el) el.setSelectionRange(0, entry.type === 'dir' || !entry.name.includes('.') ? entry.name.length : entry.name.lastIndexOf('.')) }, 50)
}
async function confirmDialog () {
  const name = dialog.value.trim().replace(/^\/+|\/+$/g, '')
  if (!name || dialog.busy) return
  const inHere = (n: string) => (path.value ? path.value + '/' : '') + n
  dialog.busy = true
  try {
    if (dialog.kind === 'mkdir') {
      await post(`${api.value}/mkdir`, { path: inHere(name) })
      await open(path.value)
    } else if (dialog.kind === 'newfile') {
      if (entries.value.some(e => e.name === name)) { toast.add({ title: t('common.error'), description: `${name}: already exists`, color: 'error' }); return }
      await put(`${api.value}/file`, { path: inHere(name), content: '' })
      await open(path.value)
      const e = entries.value.find(x => x.path === inHere(name))
      if (e) await edit(e)
    } else {
      const from = dialog.entry.path
      const parent = from.split('/').slice(0, -1).join('/')
      if (name === dialog.entry.name) { dialog.open = false; return }
      if (!closeIfAffected([from])) return
      await post(`${api.value}/rename`, { from, to: (parent ? parent + '/' : '') + name })
      selected.delete(from)
      await open(path.value)
    }
    dialog.open = false
  } catch {} finally { dialog.busy = false }
}

// ---------------------------------------------------------------- upload (buttons, drag & drop; folders keep their structure)
interface Upload { file: File; dir: string }
const filesInput = ref<HTMLInputElement | null>(null)
const folderInput = ref<HTMLInputElement | null>(null)
const progress = ref<{ label: string; pct: number } | null>(null)
function onPick (ev: Event) {
  const input = ev.target as HTMLInputElement
  const list = [...(input.files || [])].map(f => ({ file: f, dir: (f.webkitRelativePath || '').split('/').slice(0, -1).join('/') }))
  input.value = ''
  uploadAll(list)
}
async function uploadAll (list: Upload[]) {
  if (!list.length || progress.value) return
  const here = new Set(entries.value.map(e => e.name))
  const clash = [...new Set(list.map(u => u.dir ? u.dir.split('/')[0]! : u.file.name))].filter(n => here.has(n))
  if (clash.length && !confirm(t('files.replaceConfirm', { names: clash.slice(0, 8).join(', ') + (clash.length > 8 ? ', …' : '') }))) return
  const total = list.reduce((n, u) => n + u.file.size, 0) || 1
  let sent = 0, ok = 0
  const failed: string[] = []
  for (const [i, u] of list.entries()) {
    progress.value = { label: t('files.uploading', { i: i + 1, n: list.length, name: u.file.name }), pct: Math.round(sent / total * 100) }
    try {
      await upload(`${api.value}/upload`, { path: [path.value, u.dir].filter(Boolean).join('/'), name: u.file.name }, u.file, (loaded) => {
        progress.value = { label: progress.value!.label, pct: Math.round((sent + loaded) / total * 100) }
      })
      ok++
    } catch (e: any) {
      failed.push(`${u.dir ? u.dir + '/' : ''}${u.file.name}: ${e.message}`)
    }
    sent += u.file.size
  }
  progress.value = null
  if (ok) toast.add({ title: t('files.uploaded', { n: ok }), color: 'success', icon: 'i-lucide-upload' })
  if (failed.length) toast.add({ title: t('files.uploadFailed', { n: failed.length }), description: failed.slice(0, 3).join('\n'), color: 'error', icon: 'i-lucide-circle-alert' })
  await open(path.value)
  if (file.value && !dirty.value && list.some(u => [path.value, u.dir, u.file.name].filter(Boolean).join('/') === file.value!.path)) {
    file.value = await get(`${api.value}/file`, { path: file.value.path })
    content.value = file.value!.content
  }
}

const dragging = ref(false)
let dragDepth = 0
const hasFiles = (ev: DragEvent) => [...(ev.dataTransfer?.types || [])].includes('Files')
function onDragEnter (ev: DragEvent) {
  if (!hasFiles(ev)) return
  ev.preventDefault()
  dragDepth++
  dragging.value = true
}
function onDragLeave () {
  if (dragDepth > 0 && --dragDepth === 0) dragging.value = false
}
async function onDrop (ev: DragEvent) {
  dragDepth = 0
  dragging.value = false
  const dt = ev.dataTransfer
  if (!dt) return
  // the entries must be taken before the first await (the drop data is gone afterwards)
  const roots = [...dt.items].filter(i => i.kind === 'file').map(i => (i as any).webkitGetAsEntry?.()).filter(Boolean)
  const plain = roots.length ? [] : [...dt.files]
  const list: Upload[] = plain.map(f => ({ file: f, dir: '' }))
  for (const r of roots) await collect(r, '', list)
  uploadAll(list)
}
async function collect (entry: any, dir: string, out: Upload[]): Promise<void> {
  if (entry.isFile) {
    out.push({ file: await new Promise<File>((res, rej) => entry.file(res, rej)), dir })
  } else if (entry.isDirectory) {
    const sub = dir ? `${dir}/${entry.name}` : entry.name
    const reader = entry.createReader()
    let batch: any[]
    do {
      batch = await new Promise<any[]>((res, rej) => reader.readEntries(res, rej))
      for (const c of batch) await collect(c, sub, out)
    } while (batch.length)
  }
}
</script>
