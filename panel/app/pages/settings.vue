<template>
  <UDashboardPanel id="settings">
    <template #header>
      <UDashboardNavbar :title="t('settings.title')"><template #leading><UDashboardSidebarCollapse /></template></UDashboardNavbar>
    </template>
    <template #body>
      <div v-if="s" class="grid gap-4 xl:grid-cols-2">
        <UCard>
          <template #header><div class="font-semibold">{{ t('settings.password') }}</div></template>
          <div class="space-y-3">
            <UAlert :color="s.passwordEnabled ? 'success' : 'info'" variant="subtle" :icon="s.passwordEnabled ? 'i-lucide-lock' : 'i-lucide-lock-open'" :title="s.passwordEnabled ? t('settings.passwordOn') : t('settings.passwordOff')" />
            <UFormField :label="t('settings.newPassword')"><UInput v-model="pw" type="password" autocomplete="new-password" /></UFormField>
            <div class="flex gap-2">
              <UButton icon="i-lucide-key-round" :label="t('settings.setPassword')" :disabled="pw.length < 8" @click="setPassword" />
              <UButton v-if="s.passwordEnabled" color="error" variant="soft" :label="t('settings.disablePassword')" @click="disablePassword" />
            </div>
          </div>
        </UCard>
        <UCard>
          <template #header><div class="font-semibold">{{ t('settings.token') }}</div></template>
          <div class="space-y-3">
            <div class="text-sm text-muted">{{ t('settings.tokenHint', { file: s.tokenFile }) }}</div>
            <UButton color="warning" variant="soft" icon="i-lucide-refresh-ccw" :label="t('settings.rotate')" @click="rotate" />
          </div>
        </UCard>
        <UCard>
          <template #header><div class="font-semibold">{{ t('settings.access') }}</div></template>
          <div class="space-y-3">
            <UFormField :label="t('settings.port')"><UInput v-model.number="port" type="number" /></UFormField>
            <UFormField :label="t('settings.bind')" :description="`${t('settings.resolved')}: ${s.resolvedBind.join(', ')}`"><UInput v-model="bind" class="w-full font-mono" /></UFormField>
            <div v-if="ifaces.length" class="text-xs text-muted">{{ t('settings.detected') }}: <span v-for="i in ifaces" :key="i.name + i.address" class="mr-2"><code>{{ i.name }}</code> {{ i.address }} ({{ i.kind }})</span></div>
            <UFormField :label="t('settings.allowlist')"><UTextarea v-model="allowlist" :rows="3" class="w-full font-mono" /></UFormField>
            <UFormField :label="t('settings.hosts')"><UInput v-model="hosts" class="w-full font-mono" /></UFormField>
            <div class="text-xs text-muted">{{ t('settings.restartHint') }}</div>
            <div class="flex gap-2">
              <UButton icon="i-lucide-save" :label="t('common.save')" @click="saveAccess" />
              <UButton color="neutral" variant="soft" icon="i-lucide-power" :label="t('settings.restartPanel')" @click="restartPanel" />
            </div>
          </div>
        </UCard>
        <UCard>
          <template #header><div class="font-semibold">{{ t('web.settings') }}</div></template>
          <div class="space-y-3">
            <div class="text-xs text-muted">{{ t('web.settingsHint') }}</div>
            <USwitch v-model="webOn" :label="t('web.enabled')" />
            <UFormField :label="t('web.port')" :description="t('web.portHint', { port: s.port + 1 })"><UInput v-model="webPortIn" type="number" :placeholder="String(s.port + 1)" /></UFormField>
            <UFormField :label="t('web.publicUrl')" :description="t('web.publicUrlHint')"><UInput v-model="webUrl" class="w-full font-mono" placeholder="https://web.example.net" /></UFormField>
            <UFormField :label="t('web.allowlist')" :description="t('web.allowlistHint')"><UTextarea v-model="webAllow" :rows="2" class="w-full font-mono" /></UFormField>
            <div class="text-xs text-muted">{{ s.web.listening.length ? t('web.listening', { list: s.web.listening.map((a: string) => `${a}:${s.web.port}`).join(', ') }) : t('web.notListening') }}</div>
            <UButton icon="i-lucide-save" :label="t('common.save')" @click="saveWeb" />
          </div>
        </UCard>
        <UCard>
          <template #header><div class="font-semibold">{{ t('settings.timezone') }}</div></template>
          <div class="space-y-3">
            <UFormField :label="t('settings.timezone')"><UInput v-model="timezone" /></UFormField>
            <UFormField :label="t('settings.stopWarning')"><UInput v-model.number="warn" type="number" :min="0" :max="600" /></UFormField>
            <UFormField :label="t('settings.stopMessage')" :hint="t('settings.messageHint')"><UInput v-model="stopMsg" class="w-full" /></UFormField>
            <UFormField :label="t('settings.restartMessage')" :hint="t('settings.messageHint')"><UInput v-model="restartMsg" class="w-full" /></UFormField>
            <UButton icon="i-lucide-save" :label="t('common.save')" @click="saveGeneral" />
          </div>
        </UCard>
        <UCard class="xl:col-span-2">
          <template #header><div class="font-semibold">{{ t('settings.extra') }}</div></template>
          <div class="text-xs text-muted mb-2">{{ t('settings.extraHint') }}</div>
          <div v-for="(e, i) in extra" :key="i" class="mb-2 grid gap-2 sm:grid-cols-6">
            <UInput v-model="e.tmux" :placeholder="t('settings.session')" />
            <UInput v-model="e.name" :placeholder="t('settings.label')" />
            <UInput v-model="e.cpus" :placeholder="t('jvm.cpus')" />
            <UInput v-model.number="e.weight" type="number" placeholder="CPUWeight" />
            <UInput v-model.number="e.oomScoreAdj" type="number" :placeholder="t('settings.oom')" />
            <UButton color="error" variant="ghost" icon="i-lucide-x" @click="extra.splice(i, 1)" />
          </div>
          <div class="flex gap-2">
            <UButton size="sm" color="neutral" variant="soft" icon="i-lucide-plus" :label="t('common.add')" @click="extra.push({ tmux: '', name: '', cpus: '', weight: 25 })" />
            <UButton size="sm" icon="i-lucide-save" :label="t('jvm.apply')" @click="saveExtra" />
          </div>
        </UCard>
      </div>
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
const { t } = useT()
const { get, put, post } = useApi()
const toast = useToast()
const s = ref<any>(null)
const pw = ref('')
const port = ref(8420)
const bind = ref('')
const allowlist = ref('')
const hosts = ref('')
const timezone = ref('')
const warn = ref(60)
const stopMsg = ref('')
const restartMsg = ref('')
const extra = ref<any[]>([])
const webOn = ref(true)
const webPortIn = ref<string | number>('')
const webUrl = ref('')
const webAllow = ref('')
async function load () {
  s.value = await get('/settings')
  port.value = s.value.port
  bind.value = s.value.bind.join(', ')
  allowlist.value = s.value.allowlist.join('\n')
  hosts.value = s.value.allowedHosts.join(', ')
  timezone.value = s.value.timezone
  warn.value = s.value.defaultStopWarningSeconds
  stopMsg.value = s.value.stopMessage
  restartMsg.value = s.value.restartMessage
  extra.value = clone(s.value.extraPriority || [])
  webOn.value = s.value.web.enabled
  webPortIn.value = s.value.web.configuredPort ?? ''
  webUrl.value = s.value.web.publicUrl
  webAllow.value = (s.value.web.allowlist || []).join('\n')
}
const ifaces = ref<any[]>([])
onMounted(async () => { await load(); ifaces.value = await get('/settings/interfaces').catch(() => []) })
const ok = () => toast.add({ title: t('common.saved'), color: 'success' })
async function setPassword () { try { await post('/settings/password', { password: pw.value }); pw.value = ''; ok(); await load() } catch {} }
async function disablePassword () { try { await post('/settings/password', { enabled: false }); ok(); await load() } catch {} }
async function rotate () { if (!confirm(t('settings.rotate') + '?')) return; try { await post('/settings/token'); ok() } catch {} }
const list = (v: string) => v.split(/[\s,]+/).filter(Boolean)
async function saveAccess () {
  try {
    const r = await put('/settings', { port: port.value, bind: list(bind.value), allowlist: list(allowlist.value), allowedHosts: list(hosts.value) })
    toast.add({ title: t('common.saved'), description: r.restartRequired ? t('settings.restartHint') : '', color: 'success' })
    await load()
  } catch {}
}
async function saveGeneral () {
  try { await put('/settings', { timezone: timezone.value, defaultStopWarningSeconds: warn.value, stopMessage: stopMsg.value, restartMessage: restartMsg.value }); ok(); await load() } catch {}
}
async function saveWeb () {
  try {
    await put('/settings', { web: { enabled: webOn.value, port: webPortIn.value === '' ? null : Number(webPortIn.value), publicUrl: webUrl.value, allowlist: list(webAllow.value) } })
    ok()
    await load()
  } catch {}
}
async function saveExtra () {
  try { await put('/settings/extra-priority', { extraPriority: extra.value.filter(e => e.tmux).map(e => ({ ...e, cpus: e.cpus || undefined, oomScoreAdj: e.oomScoreAdj === '' ? undefined : e.oomScoreAdj })) }); ok(); await load() } catch {}
}
async function restartPanel () {
  try { await post('/settings/restart-panel'); toast.add({ title: t('settings.restartPanel'), description: '…', color: 'info' }); setTimeout(() => location.reload(), 6000) } catch {}
}
</script>
