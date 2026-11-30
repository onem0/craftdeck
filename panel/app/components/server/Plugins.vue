<template>
  <div class="space-y-4">
    <UCard>
      <template #header>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="font-semibold">{{ t('plugins.installed') }} ({{ data?.plugins.length || 0 }})</div>
          <div class="flex flex-wrap gap-2">
            <UButton size="sm" color="neutral" variant="soft" icon="i-lucide-refresh-ccw" :label="t('plugins.checkUpdates')" :loading="checking" @click="checkUpdates" />
            <label class="inline-flex">
              <input type="file" accept=".jar" class="hidden" @change="upload">
              <span class="inline-flex cursor-pointer items-center gap-1 rounded-md bg-elevated px-2.5 py-1.5 text-sm font-medium"><UIcon name="i-lucide-upload" />{{ t('plugins.upload') }}</span>
            </label>
          </div>
        </div>
      </template>
      <div class="divide-y divide-default">
        <div v-for="p in data?.plugins || []" :key="p.file" class="flex flex-wrap items-center justify-between gap-2 py-2">
          <div class="min-w-0">
            <div class="font-medium" :class="p.enabled ? '' : 'text-muted line-through'">{{ p.meta?.name || p.file }} <span class="text-xs text-muted">{{ p.meta?.version }}</span></div>
            <div class="text-xs text-muted truncate">{{ p.file }} · {{ fmtBytes(p.size) }}<span v-if="p.meta?.description"> · {{ p.meta.description }}</span></div>
            <div v-if="updates[p.file]" class="text-xs" :class="updates[p.file].updateAvailable ? 'text-warning' : 'text-muted'">
              {{ updates[p.file].updateAvailable ? `${t('plugins.updateAvailable')}: ${updates[p.file].latest}` : (updates[p.file].modrinth ? t('plugins.upToDate') : t('plugins.notOnModrinth')) }}
            </div>
          </div>
          <div class="flex flex-wrap gap-1">
            <UButton v-if="updates[p.file]?.updateAvailable" size="xs" color="warning" variant="soft" icon="i-lucide-arrow-up-circle" :label="t('plugins.update')" @click="doUpdate(p)" />
            <UButton v-if="p.configDir" size="xs" color="neutral" variant="soft" icon="i-lucide-folder-cog" :label="t('plugins.config')" @click="configDir = p.configDir" />
            <UButton size="xs" color="neutral" variant="soft" :label="p.enabled ? t('plugins.disable') : t('plugins.enable')" @click="toggle(p)" />
            <UButton size="xs" color="error" variant="ghost" icon="i-lucide-trash-2" :aria-label="t('plugins.remove')" @click="remove(p)" />
          </div>
        </div>
      </div>
    </UCard>
    <FileBrowser v-if="configDir" :id="id" :key="configDir" :start="configDir" />
    <UCard>
      <template #header>
        <div class="font-semibold">{{ t('plugins.search') }} <span v-if="data?.mcVersion || sw.isProxy(type)" class="text-xs text-muted">· {{ t('plugins.fits', { v: sw.isProxy(type) ? sw.label(type) : `${sw.label(type)} ${data?.mcVersion}` }) }}</span></div>
      </template>
      <form class="flex gap-2" @submit.prevent="search">
        <UInput v-model="q" icon="i-lucide-search" class="flex-1" placeholder="Search Modrinth …" />
        <UButton type="submit" :label="t('common.search')" :loading="searching" />
      </form>
      <div class="mt-3 grid gap-2 md:grid-cols-2">
        <div v-for="h in hits" :key="h.id" class="flex gap-3 rounded border border-default p-2">
          <img v-if="h.icon" :src="h.icon" alt="" class="size-10 rounded" referrerpolicy="no-referrer">
          <div class="min-w-0 flex-1">
            <div class="font-medium">{{ h.title }} <span class="text-xs text-muted">{{ h.author }}</span></div>
            <div class="text-xs text-muted line-clamp-2">{{ h.description }}</div>
            <div class="text-xs text-muted">{{ h.downloads.toLocaleString() }} {{ t('plugins.downloads') }}</div>
          </div>
          <UButton size="xs" icon="i-lucide-download" :label="t('plugins.install')" :loading="installing === h.id" @click="install(h)" />
        </div>
      </div>
      <div class="mt-2 text-xs text-muted">{{ t('plugins.deps') }}</div>
    </UCard>
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{ id: string; type: string }>()
const emit = defineEmits<{ changed: [] }>()
const { t, fmtBytes } = useT()
const { get, post, del, request, waitJob } = useApi()
const sw = useSoftware()
const toast = useToast()
const { data, refresh } = useLoad<any>(() => `/servers/${props.id}/plugins`)
const updates = ref<Record<string, any>>({})
const checking = ref(false)
const q = ref('')
const hits = ref<any[]>([])
const searching = ref(false)
const installing = ref<string | null>(null)
const configDir = ref<string | null>(null)
async function checkUpdates () {
  checking.value = true
  try { updates.value = Object.fromEntries((await get<any[]>(`/servers/${props.id}/plugins-updates`)).map(u => [u.file, u])) } catch {} finally { checking.value = false }
}
async function search () {
  searching.value = true
  try { hits.value = (await get(`/servers/${props.id}/modrinth/search`, { q: q.value })).hits } catch {} finally { searching.value = false }
}
async function install (h: any) {
  installing.value = h.id
  try { await waitJob(await post(`/servers/${props.id}/modrinth/install`, { project: h.id })); await refresh(); emit('changed') } catch {} finally { installing.value = null }
}
async function doUpdate (p: any) {
  try { await waitJob(await post(`/servers/${props.id}/plugins/${encodeURIComponent(p.file)}/update`)); await refresh(); await checkUpdates(); emit('changed') } catch {}
}
async function toggle (p: any) {
  try { await post(`/servers/${props.id}/plugins/${encodeURIComponent(p.file)}/${p.enabled ? 'disable' : 'enable'}`); toast.add({ title: t('common.restartRequired'), color: 'warning' }); await refresh(); emit('changed') } catch {}
}
async function remove (p: any) {
  if (!confirm(t('plugins.removeConfirm', { name: p.meta?.name || p.file }))) return
  try { await del(`/servers/${props.id}/plugins/${encodeURIComponent(p.file)}`); await refresh(); emit('changed') } catch {}
}
async function upload (e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0]
  if (!f) return
  const fd = new FormData()
  fd.append('file', f)
  try {
    const r = await request(`/servers/${props.id}/plugins/upload`, { method: 'POST', body: fd })
    toast.add({ title: t('common.saved'), description: `${r.file} · sha256 ${r.sha256.slice(0, 16)}…`, color: 'success' })
    await refresh(); emit('changed')
  } catch {}
}
</script>
