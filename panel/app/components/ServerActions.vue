<template>
  <div class="flex flex-wrap gap-2">
    <UButton v-if="!server.running" icon="i-lucide-play" :label="t('common.start')" color="primary" :loading="busy === 'start'" @click="run('start')" />
    <template v-else>
      <UButton icon="i-lucide-rotate-cw" :label="t('common.restart')" color="neutral" variant="soft" :loading="busy === 'restart'" @click="ask('restart')" />
      <UButton icon="i-lucide-square" :label="t('common.stop')" color="error" variant="soft" :loading="busy === 'stop'" @click="ask('stop')" />
      <UButton v-if="stuck" icon="i-lucide-zap" :label="t('server.forceStop')" color="error" :title="t('server.forceStopHint', { name: server.name })" :loading="killing" @click="forceStop" />
    </template>
    <UModal v-model:open="confirmOpen" :title="confirmTitle">
      <template #body>
        <p class="text-sm">{{ confirmText }}</p>
        <UAlert v-if="playerCount" class="mt-3" color="warning" variant="subtle" icon="i-lucide-users" :title="t('server.warnTitle')" :description="t('server.warnText', { n: playerCount, s: warn })" />
        <UFormField v-if="playerCount" :label="t('server.stopWarning')" class="mt-3">
          <UInput v-model.number="warn" type="number" :min="0" :max="600" />
        </UFormField>
        <pre v-if="log.length" class="mt-3 max-h-48 overflow-auto rounded bg-elevated p-2 text-xs">{{ log.join('\n') }}</pre>
        <UAlert v-if="offerForce" class="mt-3" color="error" variant="subtle" icon="i-lucide-zap" :title="t('server.forceStop')" :description="t('server.forceStopHint', { name: server.name })" />
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton v-if="offerForce" class="mr-auto" color="error" icon="i-lucide-zap" :label="t('server.forceStop')" :loading="killing" @click="forceStop" />
          <UButton color="neutral" variant="ghost" :label="t('common.close')" @click="confirmOpen = false" />
          <UButton :color="pending === 'stop' ? 'error' : 'primary'" :label="t('common.confirm')" :loading="!!busy" :disabled="!!busy || killing" @click="run(pending!)" />
        </div>
      </template>
    </UModal>
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{ server: { id: string; name: string; running: boolean; players: any[] | null; role?: string; stoppingS?: number | null } ; defaultWarn?: number }>()
const emit = defineEmits<{ done: [] }>()
const { t } = useT()
const toast = useToast()
const { post, waitJob } = useApi()
const busy = ref<string | null>(null)
const killing = ref(false)
const confirmOpen = ref(false)
const pending = ref<'stop' | 'restart' | null>(null)
const warn = ref(props.defaultWarn ?? 60)
const log = ref<string[]>([])
/** The stop of this dialog's job has been waiting long enough for the server to end. */
const jobStuck = ref(false)
/** The stop/restart of this dialog failed (e.g. still running after 240 s, console not reachable). */
const failed = ref(false)
const playerCount = computed(() => props.server.players?.length || 0)
const confirmTitle = computed(() => (pending.value === 'stop' ? t('common.stop') : t('common.restart')) + ' – ' + props.server.name)
const confirmText = computed(() => t(pending.value === 'stop' ? 'server.stopConfirm' : 'server.restartConfirm', { name: props.server.name }))
/** A stop (from anywhere: this panel, CLI, automation) waits for the server to end – shown next to the buttons. */
const stuck = computed(() => props.server.running && (props.server.stoppingS ?? -1) >= FORCE_STOP_AFTER_S)
const offerForce = computed(() => jobStuck.value || (props.server.running && (failed.value || stuck.value)))
function ask (a: 'stop' | 'restart') { pending.value = a; log.value = []; failed.value = false; confirmOpen.value = true }
async function run (a: 'start' | 'stop' | 'restart') {
  busy.value = a
  failed.value = false
  let waitingSince = 0
  try {
    const job = await post(`/servers/${props.server.id}/${a}`, a === 'start' ? {} : { warnSeconds: playerCount.value ? warn.value : 0 })
    // the job says when the stop command went out; measured with the browser clock from the first time it is seen
    const j = await waitJob(job, lines => log.value.push(...lines), (u) => {
      waitingSince = u.stopSentAt && u.state === 'running' ? waitingSince || Date.now() : 0
      jobStuck.value = !!waitingSince && Date.now() - waitingSince >= FORCE_STOP_AFTER_S * 1000
    })
    if (a !== 'start' && j.state === 'failed') failed.value = true
    else if (a !== 'start') setTimeout(() => { confirmOpen.value = false }, 800)
    emit('done')
  } catch {} finally { busy.value = null; jobStuck.value = false }
}
async function forceStop () {
  killing.value = true
  try {
    await post(`/servers/${props.server.id}/kill`)
    // a stop job of this dialog notices it and finishes on its own
    if (!busy.value) {
      toast.add({ title: t('common.done'), description: t('server.forceStopped', { name: props.server.name }), color: 'success', icon: 'i-lucide-check' })
      failed.value = false
      confirmOpen.value = false
      emit('done')
    }
  } catch {} finally { killing.value = false }
}
</script>
