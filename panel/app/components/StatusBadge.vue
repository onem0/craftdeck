<template>
  <UBadge :color="color" variant="subtle" :icon="icon" :label="label" />
</template>

<script setup lang="ts">
const props = defineProps<{ running: boolean; ready?: boolean; reachable?: boolean }>()
const { t } = useT()
const color = computed(() => (props.reachable === false ? 'warning' : props.running ? (props.ready === false ? 'warning' : 'success') : 'neutral'))
const icon = computed(() => (props.reachable === false ? 'i-lucide-unplug' : props.running ? (props.ready === false ? 'i-lucide-loader' : 'i-lucide-circle-check') : 'i-lucide-circle-pause'))
const label = computed(() => (props.reachable === false ? t('common.unreachable') : props.running ? (props.ready === false ? t('common.starting') : t('common.running')) : t('common.stopped')))
</script>
