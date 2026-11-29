<template>
  <div v-if="show" class="pointer-events-none fixed inset-x-0 bottom-4 z-40 flex justify-center px-3">
    <UAlert class="pointer-events-auto w-full max-w-2xl shadow-lg" color="warning" variant="solid"
            :icon="setup.bootstrapping ? 'i-lucide-loader-circle' : 'i-lucide-network'" :ui="{ icon: setup.bootstrapping ? 'animate-spin' : '' }"
            :title="setup.bootstrapping ? t('setup.creatingProxy') : t('setup.noProxy')"
            :description="setup.bootstrapping ? '' : setup.bootstrapError ? t('setup.bootstrapFailed', { e: setup.bootstrapError }) : t('setup.noProxyText')"
            :actions="setup.bootstrapping ? [] : [{ label: t('setup.createProxy'), color: 'neutral', variant: 'solid', icon: 'i-lucide-plus', onClick: open }]" />
  </div>
</template>

<script setup lang="ts">
const { t } = useT()
const { setup, open } = useSetup()
const route = useRoute()
const show = computed(() => !!setup.value && (setup.value.noProxy || setup.value.bootstrapping) && route.path !== '/login')
</script>
