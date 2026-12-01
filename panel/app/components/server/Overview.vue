<template>
  <div class="grid gap-4 lg:grid-cols-2">
    <UCard>
      <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt class="text-muted">ID</dt><dd>{{ info.id }}</dd>
        <dt class="text-muted">{{ t('server.status') }}</dt><dd><StatusBadge :running="info.running" :ready="info.ready" :reachable="info.reachable" /></dd>
        <dt class="text-muted">{{ t('server.software') }}</dt><dd>{{ sw.label(info.type) }}</dd>
        <dt class="text-muted">{{ t('common.version') }}</dt><dd>{{ info.version || '–' }}</dd>
        <dt class="text-muted">{{ t('server.port') }}</dt><dd>{{ info.port }}</dd>
        <dt class="text-muted">{{ t('server.pid') }}</dt><dd>{{ info.pid || '–' }}</dd>
        <dt class="text-muted">{{ t('server.tmux') }}</dt><dd><code>{{ info.tmux }}</code> <UBadge v-if="!info.tmuxSession" color="neutral" variant="outline" size="sm" :label="t('common.none')" /></dd>
        <dt class="text-muted">{{ t('server.dir') }}</dt><dd class="break-all"><code>{{ info.dir }}</code></dd>
        <dt class="text-muted">{{ t('dashboard.ram') }}</dt><dd>{{ info.stats ? info.stats.rssMb + ' MB' : '–' }} <span v-if="info.jvm?.xmx" class="text-muted">(-Xmx{{ info.jvm.xmx }})</span></dd>
        <dt class="text-muted">{{ t('dashboard.cpu') }}</dt><dd>{{ info.stats?.cpuPct ?? '–' }} % · {{ t('jvm.cpus') }}: {{ info.priorityNow?.cpus || '–' }}</dd>
        <template v-if="sw.paperFamily(info.type)"><dt class="text-muted">TPS / MSPT</dt><dd>{{ info.tps ? info.tps.join(' · ') : '–' }} / {{ info.mspt ?? '–' }}</dd></template>
        <dt class="text-muted">RCON</dt><dd>{{ !sw.isProxy(info.type) ? (info.rcon ? t('common.on') : t('common.off')) : '–' }}</dd>
      </dl>
    </UCard>
    <UCard>
      <div class="space-y-4">
        <UFormField :label="t('server.displayName')"><UInput v-model="name" class="w-full" /></UFormField>
        <UFormField :label="t('server.stopWarning')"><UInput v-model.number="warn" type="number" :min="0" :max="600" /></UFormField>
        <UFormField :description="t('server.autostartHint')"><USwitch v-model="autostart" :label="t('server.autostart')" /></UFormField>
        <UButton icon="i-lucide-save" :label="t('common.save')" :loading="busy" @click="save" />
      </div>
    </UCard>
    <UCard v-if="info.type !== 'velocity'" class="lg:col-span-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div class="font-semibold text-error">{{ t('server.remove') }}</div>
          <div class="text-sm text-muted">{{ t('server.removeText') }}</div>
        </div>
        <div class="flex gap-2">
          <UInput v-model="confirmId" :placeholder="info.id" />
          <UButton color="error" variant="soft" icon="i-lucide-archive" :label="t('server.remove')" :disabled="confirmId !== info.id" :loading="removing" @click="remove" />
        </div>
      </div>
    </UCard>
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{ info: any }>()
const emit = defineEmits<{ changed: [] }>()
const { t } = useT()
const { put, del, waitJob } = useApi()
const sw = useSoftware()
const toast = useToast()
const name = ref(props.info.name)
const warn = ref(props.info.stopWarningSeconds)
const autostart = ref(props.info.autostart)
const busy = ref(false)
const confirmId = ref('')
const removing = ref(false)
async function save () {
  busy.value = true
  try {
    await put(`/servers/${props.info.id}/settings`, { name: name.value, stopWarningSeconds: warn.value, autostart: autostart.value })
    toast.add({ title: t('common.saved'), color: 'success' })
    emit('changed')
  } catch {} finally { busy.value = false }
}
async function remove () {
  removing.value = true
  try {
    const job = await del(`/servers/${props.info.id}`, { confirm: confirmId.value })
    const j = await waitJob(job)
    if (j.state === 'done') navigateTo('/servers')
  } catch {} finally { removing.value = false }
}
</script>
