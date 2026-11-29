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
            <UFormField :label="t('wizard.version')"><USelect v-model="f.mcVersion" :items="opts.paperVersions" /></UFormField>
            <UFormField :label="t('wizard.memory')"><USelect v-model="f.memory" :items="['1G', '2G', '3G', '4G', '6G', '8G']" /></UFormField>
            <UFormField :label="t('wizard.port')" :description="`127.0.0.1 · ${opts.baseDir}/minecraft-${f.id || '…'}`"><UInput v-model.number="f.port" type="number" /></UFormField>
            <UFormField :label="t('wizard.motd')"><UInput v-model="f.motd" /></UFormField>
            <UFormField :label="t('wizard.gamemode')"><USelect v-model="f.gamemode" :items="['survival', 'creative', 'adventure', 'spectator']" /></UFormField>
            <UFormField :label="t('wizard.difficulty')"><USelect v-model="f.difficulty" :items="['peaceful', 'easy', 'normal', 'hard']" /></UFormField>
            <UFormField :label="t('wizard.maxPlayers')"><UInput v-model.number="f.maxPlayers" type="number" /></UFormField>
            <UFormField :label="t('wizard.viewDistance')"><UInput v-model.number="f.viewDistance" type="number" /></UFormField>
            <UFormField :label="t('worlds.seed')"><UInput v-model="f.seed" /></UFormField>
            <UFormField :label="t('worlds.type')"><USelect v-model="f.levelType" :items="['minecraft:normal', 'minecraft:flat', 'minecraft:large_biomes', 'minecraft:amplified']" /></UFormField>
          </div>
          <div class="grid gap-2">
            <UCheckbox v-if="opts.proxy" v-model="f.registerVelocity" :label="t('wizard.velocity')" />
            <UCheckbox v-if="opts.proxy && f.registerVelocity" v-model="f.addToTry" :label="t('wizard.tryList')" />
            <UCheckbox v-model="f.autostart" :label="t('wizard.autostart')" />
            <UCheckbox v-model="f.eula" :label="t('wizard.eula')" required />
          </div>
          <UButton type="submit" icon="i-lucide-server-cog" :label="t('wizard.create')" :loading="busy" :disabled="!f.eula || !f.id || !f.name" />
          <pre v-if="log.length" class="max-h-64 overflow-auto rounded bg-elevated p-2 text-xs">{{ log.join('\n') }}</pre>
        </form>
      </UCard>
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
const { t } = useT()
const { get, post, waitJob } = useApi()
const opts = ref<any>(null)
const f = reactive({ id: '', name: '', mcVersion: '', memory: '2G', port: 0, motd: '', gamemode: 'survival', difficulty: 'easy', maxPlayers: 20, viewDistance: 8, seed: '', levelType: 'minecraft:normal', registerVelocity: true, addToTry: false, autostart: false, eula: false })
const busy = ref(false)
const log = ref<string[]>([])
onMounted(async () => {
  opts.value = await get('/wizard/options')
  f.mcVersion = opts.value.paperVersions[0]
  f.port = opts.value.port
})
async function create () {
  busy.value = true
  log.value = []
  try {
    const j = await waitJob(await post('/servers', { ...f, seed: f.seed || undefined }), l => log.value.push(...l))
    if (j.state === 'done') navigateTo(`/servers/${f.id}`)
  } catch {} finally { busy.value = false }
}
</script>
