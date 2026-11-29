<template>
  <div v-if="visible || busy" class="pointer-events-none fixed inset-x-0 top-3 z-50 flex justify-center px-3">
    <UAlert
      class="pointer-events-auto w-full max-w-2xl shadow-lg"
      :color="phase === 'failed' ? 'error' : 'primary'"
      variant="solid"
      :icon="busy ? 'i-lucide-loader-circle' : 'i-lucide-arrow-up-circle'"
      :ui="{ icon: busy ? 'animate-spin' : '' }"
      :title="title"
      :description="description"
      :actions="busy ? [] : actions"
      :close="!busy"
      @update:open="later"
    />
  </div>
</template>

<script setup lang="ts">
const { t } = useT()
const { status, phase, message, apply, skip } = useUpdates()
const route = useRoute()
const hidden = ref<string | null>(null)
onMounted(() => { hidden.value = localStorage.getItem('craftdeck-update-later') })
const a = computed(() => status.value?.available)
const key = computed(() => a.value ? `${a.value.id}@${new Date().toISOString().slice(0, 10)}` : '')
const busy = computed(() => phase.value === 'running' || phase.value === 'restarting')
const visible = computed(() => !!a.value && status.value?.managed && hidden.value !== key.value && route.path !== '/updates')
const title = computed(() => {
  if (phase.value === 'running') return t('selfUpdate.installing', { v: a.value?.id || '' })
  if (phase.value === 'restarting') return t('selfUpdate.restarting')
  return t('selfUpdate.available', { v: a.value?.id || '' })
})
const description = computed(() => {
  if (busy.value) return t('selfUpdate.servicesKeepRunning')
  if (phase.value === 'failed') return message.value
  const n = a.value?.commits?.length
  return a.value?.channel === 'release' ? t('selfUpdate.newRelease', { v: a.value.tag || a.value.id }) : n ? t('selfUpdate.newCommits', { n, s: a.value.commits[0].subject }) : ''
})
const actions = computed(() => [
  { label: t('selfUpdate.applyRestart'), color: 'neutral' as const, variant: 'solid' as const, icon: 'i-lucide-refresh-cw', onClick: () => apply() },
  { label: t('selfUpdate.details'), color: 'neutral' as const, variant: 'outline' as const, onClick: () => navigateTo('/updates') },
  { label: t('selfUpdate.later'), color: 'neutral' as const, variant: 'ghost' as const, onClick: () => later() },
  { label: t('selfUpdate.skip'), color: 'neutral' as const, variant: 'ghost' as const, onClick: () => skip(a.value?.id) }
])
function later () {
  hidden.value = key.value
  localStorage.setItem('craftdeck-update-later', key.value)
}
</script>
