<template>
  <div class="overflow-x-auto">
    <table class="w-full text-sm">
      <thead>
        <tr class="text-left text-xs text-muted">
          <th class="py-1 pr-3 font-normal">{{ t('backups.runs.when') }}</th>
          <th class="py-1 pr-3 font-normal">{{ t('backups.runs.what') }}</th>
          <th class="py-1 pr-3 font-normal">{{ t('backups.runs.where') }}</th>
          <th class="py-1 pr-3 font-normal">{{ t('backups.runs.why') }}</th>
          <th class="py-1 pr-3 font-normal">{{ t('backups.runs.state') }}</th>
          <th class="py-1 font-normal">{{ t('backups.runs.size') }}</th>
        </tr>
      </thead>
      <tbody class="divide-y divide-default">
        <tr v-for="r in runs" :key="r.id" class="align-top">
          <td class="py-1.5 pr-3 whitespace-nowrap">{{ fmtDate(r.started) }}<div class="text-xs text-muted">{{ duration(r) }}</div></td>
          <td class="py-1.5 pr-3">{{ t(`backups.runs.kinds.${r.kind}`) }} · {{ source(r.source) }}<div v-if="r.plan" class="text-xs text-muted">{{ planName(r.plan) }}</div></td>
          <td class="py-1.5 pr-3">{{ targetName(r.target) }}</td>
          <td class="py-1.5 pr-3 text-xs">{{ reason(r.reason) }}</td>
          <td class="py-1.5 pr-3">
            <UBadge size="sm" variant="subtle" :color="r.state === 'done' ? 'success' : r.state === 'failed' ? 'error' : 'neutral'" :label="t(`backups.states.${r.state}`)" />
            <div v-if="r.message" class="max-w-md text-xs" :class="r.state === 'failed' ? 'text-error' : 'text-muted'">{{ r.message }}</div>
          </td>
          <td class="py-1.5 text-xs whitespace-nowrap"><template v-if="r.kind === 'backup' && r.state === 'done'">{{ fmtBytes(r.bytes_total) }}<div class="text-muted">+{{ fmtBytes(r.bytes_added) }} {{ t('backups.runs.added') }}</div></template></td>
        </tr>
      </tbody>
    </table>
    <div v-if="!runs.length" class="py-2 text-sm text-muted">{{ t('backups.none') }}</div>
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{ runs: any[]; targets: any[]; plans: any[] }>()
const { t, fmtDate, fmtBytes } = useT()
const targetName = (id: string) => props.targets.find(x => x.id === id)?.name || id
const planName = (id: string) => props.plans.find(x => x.id === id)?.name || id
function source (s: string) {
  if (s.startsWith('server:')) return s.slice(7)
  if (s.startsWith('template:')) return s.slice(9)
  return s === 'craftdeck' ? 'craftdeck' : s === 'luckperms' ? 'LuckPerms' : t('backups.sources.allTemplates')
}
function reason (r: string) {
  if (r.startsWith('safety:')) return `${t('backups.restore.safety')} (${r.slice(7) === 'seed' ? t('backups.reasons.seed') : t(`backups.safety.on.${r.slice(7)}`).toLowerCase()})`
  return t(`backups.reasons.${r}`)
}
function duration (r: any) {
  if (!r.finished) return ''
  const s = Math.round((Date.parse(r.finished) - Date.parse(r.started)) / 1000)
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`
}
</script>
