<template>
  <UModal v-model:open="open" :title="target ? `${t('backups.edit')}: ${target.name}` : t('backups.newTarget')" :ui="{ content: 'max-w-2xl' }">
    <template #body>
      <div class="space-y-4">
        <UFormField v-if="!target" :label="t('backups.target.type')">
          <USelect v-model="form.type" :items="(types || []).map((x: any) => ({ label: x.label, value: x.type }))" class="w-full" @update:model-value="onType" />
        </UFormField>
        <div v-else class="text-sm text-muted">{{ def?.label }}</div>
        <div v-if="def" class="text-xs text-muted">{{ def.direct ? t('backups.target.direct') : t('backups.target.viaPanel') }}</div>
        <UFormField :label="t('backups.target.name')"><UInput v-model="form.name" class="w-full" :placeholder="def?.label" /></UFormField>
        <UFormField v-if="def" :label="def.pathLabel" :description="def.pathHint"><UInput v-model="form.path" class="w-full font-mono" :placeholder="def.pathPlaceholder" /></UFormField>

        <template v-for="f in def?.fields || []" :key="f.key">
          <template v-if="!(def.oauth && f.key === 'token') && !(def.oauth && (f.key === 'drive_id' || f.key === 'drive_type'))">
            <UFormField :label="f.label + (f.required ? ' *' : '')" :description="f.secret && target?.secretsSet?.[f.key] ? t('backups.target.secretSet') : f.hint">
              <USelect v-if="f.options" v-model="form.options[f.key]" :items="f.options" class="w-60" />
              <UTextarea v-else-if="f.multiline" v-model="form.secrets[f.key]" :rows="3" class="w-full font-mono text-xs" :placeholder="f.placeholder" />
              <UInput v-else-if="f.secret" v-model="form.secrets[f.key]" type="password" autocomplete="new-password" class="w-full" :placeholder="f.placeholder" />
              <UInput v-else v-model="form.options[f.key]" class="w-full" :placeholder="f.placeholder" />
            </UFormField>
          </template>
        </template>

        <!-- cloud drives: sign in through rclone -->
        <div v-if="def?.oauth" class="space-y-2 rounded border border-default p-3">
          <div class="font-medium">{{ t('backups.target.oauth') }}</div>
          <div v-if="form.secrets.token" class="flex items-center gap-2 text-sm text-success"><UIcon name="i-lucide-check" /> {{ t('backups.target.oauthDone') }}</div>
          <UButton v-if="!oauth.url" size="sm" :loading="oauth.busy" :label="form.secrets.token || target?.secretsSet?.token ? t('backups.target.oauthAgain') : t('backups.target.oauthStart', { p: def.label })" @click="oauthStart" />
          <template v-else>
            <div class="text-sm">{{ t('backups.target.oauthStep1') }}</div>
            <ULink :to="oauth.url" target="_blank" external class="block break-all text-sm text-primary">{{ oauth.url }}</ULink>
            <div class="text-sm">{{ t('backups.target.oauthStep2') }}</div>
            <div class="flex gap-2">
              <UInput v-model="oauth.redirect" class="flex-1 font-mono text-xs" placeholder="http://127.0.0.1:53682/?state=…&code=…" />
              <UButton :loading="oauth.busy" :label="t('backups.target.oauthFinish')" @click="oauthFinish" />
            </div>
          </template>
        </div>

        <UFormField v-if="!target" :label="t('backups.target.existingKey')">
          <UInput v-model="form.key" type="password" autocomplete="off" class="w-full font-mono" />
        </UFormField>
        <pre v-if="log.length" class="max-h-48 overflow-auto rounded bg-elevated p-2 text-xs whitespace-pre-wrap">{{ log.join('\n') }}</pre>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" :label="t('common.cancel')" @click="open = false" />
        <UButton :label="t('common.save')" :loading="busy" :disabled="!def" @click="save" />
      </div>
    </template>
  </UModal>
</template>

<script setup lang="ts">
const props = defineProps<{ target: any | null; types: any[] }>()
const emit = defineEmits<{ saved: [target: any] }>()
const open = defineModel<boolean>('open', { default: false })
const { t } = useT()
const { post, put, waitJob } = useApi()
const busy = ref(false)
const log = ref<string[]>([])
const form = reactive<any>({ type: 'local', name: '', path: '', options: {}, secrets: {}, key: '' })
const oauth = reactive({ session: '', url: '', redirect: '', busy: false })
const def = computed(() => (props.types || []).find((x: any) => x.type === form.type))

function defaults (type: string) {
  const d = (props.types || []).find((x: any) => x.type === type)
  const o: Record<string, string> = {}
  for (const f of d?.fields || []) if (f.options && !f.secret) o[f.key] = f.options[0]
  if (type === 's3') o.provider = 'AWS'
  if (type === 'webdav') o.vendor = 'nextcloud'
  return o
}
function onType (v: string) { form.options = defaults(v); form.secrets = {}; Object.assign(oauth, { session: '', url: '', redirect: '' }) }

watch(open, (v) => {
  if (!v) { if (oauth.session) post('/backups/oauth/cancel').catch(() => {}); return }
  log.value = []
  Object.assign(oauth, { session: '', url: '', redirect: '', busy: false })
  const x = props.target
  if (x) Object.assign(form, { type: x.type, name: x.name, path: x.path, options: { ...x.options }, secrets: {}, key: '' })
  else Object.assign(form, { type: 'local', name: '', path: '', options: defaults('local'), secrets: {}, key: '' })
})

async function oauthStart () {
  oauth.busy = true
  try {
    const r = await post('/backups/oauth/start', { type: form.type, clientId: form.options.client_id || undefined, clientSecret: form.secrets.client_secret || undefined })
    Object.assign(oauth, { session: r.session, url: r.url, redirect: '' })
  } catch {} finally { oauth.busy = false }
}
async function oauthFinish () {
  oauth.busy = true
  try {
    const r = await post('/backups/oauth/finish', { session: oauth.session, redirect: oauth.redirect })
    form.secrets.token = r.token
    Object.assign(form.options, r.options || {})
    Object.assign(oauth, { session: '', url: '', redirect: '' })
  } catch {} finally { oauth.busy = false }
}

async function save () {
  busy.value = true
  log.value = [t('backups.target.creating')]
  const secrets = Object.fromEntries(Object.entries(form.secrets).filter(([, v]) => v))
  const body = { name: form.name || def.value?.label, path: form.path, options: form.options, secrets, ...(props.target ? {} : { type: form.type, key: form.key || undefined }) }
  try {
    const job = props.target ? await put(`/backups/targets/${props.target.id}`, body) : await post('/backups/targets', body)
    const j = await waitJob(job, lines => log.value.push(...lines))
    if (j.state === 'done') { open.value = false; emit('saved', j.result) }
  } catch {} finally { busy.value = false }
}
</script>
