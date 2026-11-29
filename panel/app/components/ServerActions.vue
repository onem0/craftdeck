<template>
  <div class="flex flex-wrap gap-2">
    <UButton v-if="!server.running" icon="i-lucide-play" :label="t('common.start')" color="primary" :loading="busy === 'start'" @click="run('start')" />
    <template v-else>
      <UButton icon="i-lucide-rotate-cw" :label="t('common.restart')" color="neutral" variant="soft" :loading="busy === 'restart'" @click="ask('restart')" />
      <UButton icon="i-lucide-square" :label="t('common.stop')" color="error" variant="soft" :loading="busy === 'stop'" @click="ask('stop')" />
    </template>
    <UModal v-model:open="confirmOpen" :title="confirmTitle">
      <template #body>
        <p class="text-sm">{{ confirmText }}</p>
        <UAlert v-if="playerCount" class="mt-3" color="warning" variant="subtle" icon="i-lucide-users" :title="t('server.warnTitle')" :description="t('server.warnText', { n: playerCount, s: warn })" />
        <UFormField v-if="playerCount" :label="t('server.stopWarning')" class="mt-3">
          <UInput v-model.number="warn" type="number" :min="0" :max="600" />
        </UFormField>
        <pre v-if="log.length" class="mt-3 max-h-48 overflow-auto rounded bg-elevated p-2 text-xs">{{ log.join('\n') }}</pre>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="ghost" :label="t('common.close')" @click="confirmOpen = false" />
          <UButton :color="pending === 'stop' ? 'error' : 'primary'" :label="t('common.confirm')" :loading="!!busy" :disabled="!!busy" @click="run(pending!)" />
        </div>
      </template>
    </UModal>
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{ server: { id: string; name: string; running: boolean; players: any[] | null; role?: string } ; defaultWarn?: number }>()
const emit = defineEmits<{ done: [] }>()
const { t } = useT()
const { post, waitJob } = useApi()
const busy = ref<string | null>(null)
const confirmOpen = ref(false)
const pending = ref<'stop' | 'restart' | null>(null)
const warn = ref(props.defaultWarn ?? 60)
const log = ref<string[]>([])
const playerCount = computed(() => props.server.players?.length || 0)
const confirmTitle = computed(() => (pending.value === 'stop' ? t('common.stop') : t('common.restart')) + ' – ' + props.server.name)
const confirmText = computed(() => t(pending.value === 'stop' ? 'server.stopConfirm' : 'server.restartConfirm', { name: props.server.name }))
function ask (a: 'stop' | 'restart') { pending.value = a; log.value = []; confirmOpen.value = true }
async function run (a: 'start' | 'stop' | 'restart') {
  busy.value = a
  try {
    const job = await post(`/servers/${props.server.id}/${a}`, a === 'start' ? {} : { warnSeconds: playerCount.value ? warn.value : 0 })
    await waitJob(job, lines => log.value.push(...lines))
    if (a !== 'start') setTimeout(() => { confirmOpen.value = false }, 800)
    emit('done')
  } catch {} finally { busy.value = null }
}
</script>
