<template>
  <UDashboardPanel id="server-new">
    <template #header>
      <UDashboardNavbar :title="t('wizard.title')"><template #leading><UDashboardSidebarCollapse /></template></UDashboardNavbar>
    </template>
    <template #body>
      <UCard v-if="opts" class="max-w-3xl">
        <form class="space-y-4" @submit.prevent="create">
          <div class="grid gap-3 sm:grid-cols-2">
            <UFormField :label="t('wizard.id')" required><UInput v-model="f.id" placeholder="survival2" /></UFormField>
            <UFormField :label="t('wizard.name')" required><UInput v-model="f.name" placeholder="Survival 2" /></UFormField>
            <UFormField :label="t('wizard.software')" :hint="current?.source">
              <USelect v-model="f.type" :items="softwareItems" class="w-full" />
            </UFormField>
            <UFormField :label="t('wizard.version')" :error="versionError || undefined">
              <USelect v-model="f.mcVersion" :items="versionList" :loading="loadingVersions" :disabled="loadingVersions || !versionList.length" class="w-full" />
            </UFormField>
            <UFormField :label="t('wizard.memory')" :description="t('wizard.memoryHint')" :error="memoryError || undefined">
              <UInput v-model="f.memory" placeholder="2G" />
            </UFormField>
            <UFormField :label="t('wizard.port')" :description="`${behindProxy ? '127.0.0.1' : t('wizard.allInterfaces')} · ${opts.baseDir}/minecraft-${f.id || '…'}`"><UInput v-model.number="f.port" type="number" /></UFormField>
            <UFormField :label="t('wizard.motd')"><UInput v-model="f.motd" /></UFormField>
            <UFormField :label="t('wizard.gamemode')"><USelect v-model="f.gamemode" :items="['survival', 'creative', 'adventure', 'spectator']" /></UFormField>
            <UFormField :label="t('wizard.difficulty')"><USelect v-model="f.difficulty" :items="['peaceful', 'easy', 'normal', 'hard']" /></UFormField>
            <UFormField :label="t('wizard.maxPlayers')"><UInput v-model.number="f.maxPlayers" type="number" /></UFormField>
            <UFormField :label="t('wizard.viewDistance')"><UInput v-model.number="f.viewDistance" type="number" /></UFormField>
            <UFormField :label="t('worlds.seed')"><UInput v-model="f.seed" /></UFormField>
            <UFormField :label="t('worlds.type')"><USelect v-model="f.levelType" :items="['minecraft:normal', 'minecraft:flat', 'minecraft:large_biomes', 'minecraft:amplified']" /></UFormField>
          </div>
          <UAlert v-if="current && opts.proxy && !current.proxied" color="info" variant="subtle" icon="i-lucide-info" :description="t('wizard.noProxy', { s: current.label })" />
          <UAlert v-else-if="current?.id === 'fabric' && f.registerVelocity && opts.proxy" color="neutral" variant="subtle" icon="i-lucide-puzzle" :description="t('wizard.fabricProxy')" />
          <div class="grid gap-2">
            <UCheckbox v-if="opts.proxy && current?.proxied" v-model="f.registerVelocity" :label="t('wizard.velocity')" />
            <UCheckbox v-if="behindProxy" v-model="f.addToTry" :label="t('wizard.tryList')" />
            <UCheckbox v-model="f.autostart" :label="t('wizard.autostart')" />
            <UCheckbox v-model="f.eula" :label="t('wizard.eula')" required />
          </div>
          <UButton type="submit" icon="i-lucide-server-cog" :label="t('wizard.create')" :loading="busy" :disabled="!f.eula || !f.id || !f.name || !f.mcVersion || !!memoryError" />
          <pre v-if="log.length" class="max-h-64 overflow-auto rounded bg-elevated p-2 text-xs">{{ log.join('\n') }}</pre>
        </form>
      </UCard>
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
import type { SoftwareEntry } from '~/composables/useSoftware'
const { t } = useT()
const { get, post, waitJob } = useApi()
const sw = useSoftware()
const opts = ref<any>(null)
const f = reactive({ id: '', name: '', type: 'paper', mcVersion: '', memory: '2G', port: 0, motd: '', gamemode: 'survival', difficulty: 'easy', maxPlayers: 20, viewDistance: 8, seed: '', levelType: 'minecraft:normal', registerVelocity: true, addToTry: false, autostart: false, eula: false })
const busy = ref(false)
const log = ref<string[]>([])
const versionList = ref<string[]>([])
const loadingVersions = ref(false)
const versionError = ref('')

const softwareItems = computed(() => (opts.value?.software || sw.list.value.filter(s => s.kind === 'server')).map((s: SoftwareEntry) => ({ label: s.label, value: s.id })))
const current = computed<SoftwareEntry | undefined>(() => (opts.value?.software || sw.list.value).find((s: SoftwareEntry) => s.id === f.type))
const behindProxy = computed(() => !!opts.value?.proxy && !!current.value?.proxied && f.registerVelocity)
const memoryError = computed(() => memoryProblem(f.memory) ? t('wizard.memoryInvalid') : '')

async function loadVersions () {
  loadingVersions.value = true
  versionError.value = ''
  const type = f.type
  try {
    const v = await sw.loadVersions(type)
    if (f.type !== type) return
    versionList.value = v.slice(0, 40)
    if (!versionList.value.includes(f.mcVersion)) f.mcVersion = versionList.value[0] || ''
  } catch {
    versionList.value = []
    f.mcVersion = ''
    versionError.value = t('wizard.versionsFailed')
  } finally { loadingVersions.value = false }
}
watch(() => f.type, loadVersions)

onMounted(async () => {
  opts.value = await get('/wizard/options')
  f.port = opts.value.port
  await loadVersions()
})
async function create () {
  busy.value = true
  log.value = []
  try {
    const j = await waitJob(await post('/servers', { ...f, memory: normalizeMemory(f.memory), seed: f.seed || undefined, registerVelocity: f.registerVelocity && !!current.value?.proxied }), l => log.value.push(...l))
    if (j.state === 'done') navigateTo(`/servers/${f.id}`)
  } catch {} finally { busy.value = false }
}
</script>
