<template>
  <div class="grid gap-4 lg:grid-cols-2">
    <UCard>
      <template #header><div class="font-semibold">{{ info.type === 'velocity' ? t('players.network') : t('players.online') }} ({{ info.players?.length || 0 }})</div></template>
      <div v-if="!info.players?.length" class="text-sm text-muted">{{ t('dashboard.noPlayers') }}</div>
      <div v-for="p in info.players || []" :key="p.name + (p.server || '')" class="flex flex-wrap items-center justify-between gap-2 border-b border-default py-2 last:border-0">
        <div><span class="font-medium">{{ p.name }}</span> <span v-if="p.server" class="text-xs text-muted">@ {{ p.server }}</span> <span v-if="p.ping !== undefined" class="text-xs text-muted">· {{ p.ping }} ms</span></div>
        <div v-if="info.type !== 'velocity'" class="flex flex-wrap gap-1">
          <UButton size="xs" color="neutral" variant="soft" :label="t('players.kick')" @click="act(p.name, 'kick')" />
          <USelect size="xs" :items="modes" :placeholder="t('players.gamemode')" class="w-32" @update:model-value="(m: string) => act(p.name, 'gamemode', m)" />
        </div>
      </div>
    </UCard>
    <UCard v-if="info.type !== 'velocity'">
      <template #header><div class="font-semibold">{{ t('common.actions') }}</div></template>
      <div class="space-y-3">
        <UFormField :label="t('players.name')"><UInput v-model="name" placeholder="Steve" /></UFormField>
        <UFormField :label="t('players.reason')"><UInput v-model="reason" class="w-full" /></UFormField>
        <div class="flex flex-wrap gap-2">
          <UButton v-for="a in actions" :key="a.key" size="sm" :color="a.color" variant="soft" :label="t(a.label)" :disabled="!/^[A-Za-z0-9_]{1,16}$/.test(name)" @click="act(name, a.key)" />
        </div>
        <pre v-if="output" class="rounded bg-elevated p-2 text-xs whitespace-pre-wrap">{{ output }}</pre>
      </div>
    </UCard>
    <UCard v-if="info.type !== 'velocity' && access" class="lg:col-span-2">
      <div class="grid gap-4 md:grid-cols-3">
        <div>
          <div class="mb-1 font-semibold">{{ t('players.ops') }}</div>
          <div v-for="o in access.ops" :key="o.uuid" class="text-sm">{{ o.name }} <span class="text-muted">(Level {{ o.level }})</span></div>
        </div>
        <div>
          <div class="mb-1 flex items-center gap-2 font-semibold">{{ t('players.whitelist') }}
            <USwitch :model-value="access.whitelistEnabled" size="sm" @update:model-value="(v: boolean) => toggleWhitelist(v)" />
          </div>
          <div v-for="o in access.whitelist" :key="o.uuid" class="text-sm">{{ o.name }}</div>
        </div>
        <div>
          <div class="mb-1 font-semibold">{{ t('players.banned') }}</div>
          <div v-for="o in access.bannedPlayers" :key="o.uuid" class="text-sm">{{ o.name }} <span class="text-muted">{{ o.reason }}</span></div>
        </div>
      </div>
    </UCard>
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{ info: any }>()
const emit = defineEmits<{ changed: [] }>()
const { t } = useT()
const { post, get } = useApi()
const name = ref('')
const reason = ref('')
const output = ref('')
const access = ref<any>(null)
const modes = ['survival', 'creative', 'adventure', 'spectator']
const actions = [
  { key: 'kick', label: 'players.kick', color: 'neutral' }, { key: 'ban', label: 'players.ban', color: 'error' }, { key: 'pardon', label: 'players.pardon', color: 'neutral' },
  { key: 'op', label: 'players.op', color: 'warning' }, { key: 'deop', label: 'players.deop', color: 'neutral' },
  { key: 'whitelist-add', label: 'players.whitelistAdd', color: 'primary' }, { key: 'whitelist-remove', label: 'players.whitelistRemove', color: 'neutral' }
] as const
async function loadAccess () { if (props.info.type !== 'velocity') access.value = await get(`/servers/${props.info.id}/access`).catch(() => null) }
onMounted(loadAccess)
async function act (player: string, action: string, mode?: string) {
  try {
    const r = await post(`/servers/${props.info.id}/players/${player}/${action}`, { reason: reason.value || undefined, mode })
    output.value = r.output
    await loadAccess()
    emit('changed')
  } catch {}
}
async function toggleWhitelist (v: boolean) {
  try { await post(`/servers/${props.info.id}/whitelist`, { enabled: v }); await loadAccess() } catch {}
}
</script>
