<template>
  <UModal v-model:open="dialogOpen" :title="t('setup.title')" :ui="{ content: 'max-w-xl' }">
    <template #body>
      <div v-if="!result" class="space-y-4">
        <p class="text-sm text-muted">{{ t('setup.intro') }}</p>
        <UAlert v-if="setup?.needsProxy" color="info" variant="subtle" icon="i-lucide-network" :title="t('setup.proxyTitle')" :description="t('setup.proxyText')" />
        <UFormField :label="t('setup.proxyPort')" :description="setup?.proxy ? t('setup.proxyRunning', { port: setup.proxy.port }) : t('setup.portHint')">
          <UInput v-model.number="port" type="number" :min="1024" :max="65535" class="w-40" :disabled="!!setup?.proxy && !setup.proxy.createdBySetup" />
        </UFormField>
        <template v-if="setup?.needsLobby">
          <UFormField :label="t('setup.lobbyMemory')" :description="t('setup.lobbyHint')" :error="memoryProblem(memory) ? t('wizard.memoryInvalid') : undefined">
            <UInput v-model="memory" placeholder="1G" class="w-40" />
          </UFormField>
        </template>
        <div class="rounded border border-default p-3">
          <UCheckbox v-model="eula" :label="t('setup.eula')" />
          <a href="https://aka.ms/MinecraftEULA" target="_blank" rel="noopener noreferrer" class="ml-6 text-sm text-primary underline">https://aka.ms/MinecraftEULA</a>
        </div>
        <div class="text-xs text-muted">{{ t('setup.permissionsHint') }}</div>
        <pre v-if="log.length" class="max-h-40 overflow-auto rounded bg-elevated p-2 text-xs">{{ log.join('\n') }}</pre>
        <UAlert v-if="error" color="error" variant="subtle" icon="i-lucide-circle-alert" :description="error" />
      </div>
      <div v-else class="space-y-3">
        <UAlert color="success" variant="subtle" icon="i-lucide-circle-check" :title="t('setup.done')" :description="lobbyCreated ? t('setup.doneText') : ''" />
        <div class="text-sm">{{ t('setup.connect') }}</div>
        <ul class="space-y-1">
          <li v-for="a in result" :key="a"><code class="rounded bg-elevated px-2 py-1 text-base">{{ a }}</code></li>
        </ul>
        <div class="text-xs text-muted">{{ t('setup.connectHint') }}</div>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" :label="t('common.close')" @click="dialogOpen = false" />
        <UButton v-if="!result" icon="i-lucide-rocket" :label="t('setup.start')" :disabled="!eula || (!!setup?.needsLobby && memoryProblem(memory))" :loading="busy" @click="run" />
      </div>
    </template>
  </UModal>
</template>

<script setup lang="ts">
const { t } = useT()
const { post, get } = useApi()
const { setup, dialogOpen, refresh } = useSetup()
const eula = ref(false)
const port = ref<number>(25565)
const memory = ref('1G')
const busy = ref(false)
const log = ref<string[]>([])
const error = ref('')
const result = ref<string[] | null>(null)
const lobbyCreated = ref(false)
watch(() => [dialogOpen.value, setup.value] as const, () => {
  if (dialogOpen.value && setup.value && !busy.value && !result.value) port.value = setup.value.proxy?.port || setup.value.suggestedPort || 25565
}, { immediate: true })
async function run () {
  busy.value = true
  error.value = ''
  log.value = []
  try {
    let j = await post('/setup', { eula: true, proxyPort: port.value, lobbyMemory: normalizeMemory(memory.value) || memory.value })
    let seen = 0
    while (j.state === 'running') {
      await new Promise(r => setTimeout(r, 1000))
      j = await get(`/jobs/${j.id}`)
      if (j.log.length > seen) { log.value.push(...j.log.slice(seen).map((l: any) => l.msg)); seen = j.log.length }
    }
    if (j.state === 'failed') error.value = j.error
    else { result.value = j.result?.addresses || []; lobbyCreated.value = !!j.result?.lobbyCreated }
    await refresh()
  } catch {} finally { busy.value = false }
}
</script>
