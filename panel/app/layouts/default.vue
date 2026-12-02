<template>
  <UDashboardGroup unit="rem" storage="local">
    <UDashboardSidebar id="main" collapsible resizable mode="drawer" :default-size="15" :min-size="12" :max-size="20" class="bg-elevated/25" :ui="{ footer: 'lg:border-t lg:border-default' }">
      <template #header="{ collapsed }">
        <NuxtLink to="/" class="flex items-center gap-2 font-semibold text-highlighted px-1">
          <img src="/favicon.svg" alt="" class="size-6 shrink-0">
          <span v-if="!collapsed" class="truncate">craftdeck</span>
        </NuxtLink>
      </template>
      <template #default="{ collapsed }">
        <UNavigationMenu :collapsed="collapsed" :items="items" orientation="vertical" tooltip popover />
      </template>
      <template #footer="{ collapsed }">
        <div class="flex w-full items-center gap-1" :class="collapsed ? 'flex-col' : ''">
          <UColorModeButton size="sm" />
          <UButton v-if="passwordEnabled" icon="i-lucide-log-out" color="neutral" variant="ghost" size="sm" :aria-label="t('nav.logout')" @click="logout" />
        </div>
      </template>
    </UDashboardSidebar>
    <slot />
    <UpdateBanner />
    <ProxyBanner />
    <SetupDialog />
  </UDashboardGroup>
</template>

<script setup lang="ts">
const { t } = useT()
const { post } = useApi()
const { status: updates } = useUpdates()
const passwordEnabled = ref(false)
onMounted(async () => {
  try { passwordEnabled.value = (await $fetch<{ passwordEnabled: boolean }>('/api/v1/auth/status')).passwordEnabled } catch {}
})
const items = computed(() => [[
  { label: t('nav.dashboard'), icon: 'i-lucide-layout-dashboard', to: '/' },
  { label: t('nav.cloud'), icon: 'i-lucide-cloud', to: '/cloud' },
  { label: t('nav.servers'), icon: 'i-lucide-server', to: '/servers' },
  { label: t('nav.proxy'), icon: 'i-lucide-radio-tower', to: '/proxy' },
  { label: t('nav.permissions'), icon: 'i-lucide-shield-check', to: '/permissions' },
  { label: t('nav.modules'), icon: 'i-lucide-puzzle', to: '/modules' },
  { label: t('nav.automation'), icon: 'i-lucide-calendar-clock', to: '/automation' },
  { label: t('nav.backups'), icon: 'i-lucide-archive', to: '/backups' },
  { label: t('nav.mcp'), icon: 'i-lucide-bot', to: '/mcp-server' },
  { label: t('nav.audit'), icon: 'i-lucide-scroll-text', to: '/audit' },
  { label: t('nav.updates'), icon: 'i-lucide-arrow-up-circle', to: '/updates', badge: updates.value?.available ? '1' : updates.value?.bridges?.some((b: any) => b.state === 'outdated') ? '!' : undefined },
  { label: t('nav.settings'), icon: 'i-lucide-settings', to: '/settings' }
]])
async function logout () {
  await post('/auth/logout')
  navigateTo('/login')
}
</script>
