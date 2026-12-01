<template>
  <div class="space-y-2">
    <div class="flex flex-wrap items-center gap-1.5">
      <span class="text-xs text-muted">{{ t('proxyPage.when') }}</span>
      <UBadge v-if="!summary.length" color="neutral" variant="subtle" size="sm" :label="t('proxyPage.always')" />
      <UBadge v-for="s in summary" :key="s" color="neutral" variant="subtle" size="sm" class="font-mono" :label="s" />
      <UBadge v-if="prio" color="primary" variant="subtle" size="sm" :label="t('proxyPage.priorityN', { n: prio })" />
      <UBadge v-if="bad.length" color="error" variant="subtle" size="sm" icon="i-lucide-circle-alert" :label="t('proxyPage.state.invalid')" />
      <UButton size="xs" color="neutral" variant="link" :icon="open ? 'i-lucide-chevron-up' : 'i-lucide-sliders-horizontal'" :label="open ? t('proxyPage.hideConditions') : t('proxyPage.editConditions')" @click="open = !open" />
    </div>
    <div v-if="open" class="grid gap-x-4 gap-y-3 rounded-md border border-default bg-elevated/40 p-3 sm:grid-cols-2">
      <UFormField :label="t('proxyPage.cond.days')" class="sm:col-span-2">
        <div class="flex flex-wrap gap-1">
          <UButton v-for="d in DAYS" :key="d" size="xs" :color="hasDay(d) ? 'primary' : 'neutral'" :variant="hasDay(d) ? 'solid' : 'outline'" :label="t(`proxyPage.day.${d}`)" @click="toggleDay(d)" />
        </div>
      </UFormField>
      <UFormField :label="t('proxyPage.cond.time')" :description="t('proxyPage.cond.timeHint')" :error="bad.includes('time') ? t('proxyPage.cond.timeBad') : undefined">
        <div class="flex items-center gap-1">
          <UInput :model-value="timePart(0)" type="time" class="w-36" @update:model-value="(x: string) => setTime(0, x)" />
          <span class="text-muted">–</span>
          <UInput :model-value="timePart(1)" type="time" class="w-36" @update:model-value="(x: string) => setTime(1, x)" />
          <UButton v-if="entry.time" size="xs" color="neutral" variant="ghost" icon="i-lucide-x" :title="t('proxyPage.clear')" @click="clearTime" />
        </div>
      </UFormField>
      <UFormField :label="t('proxyPage.cond.dates')" :description="t('proxyPage.cond.datesHint')" :error="bad.includes('from') || bad.includes('until') ? t('proxyPage.cond.datesBad') : undefined">
        <div class="flex items-center gap-1">
          <UInput v-model="entry.from" placeholder="12-24" class="w-36 font-mono" />
          <span class="text-muted">→</span>
          <UInput v-model="entry.until" placeholder="12-26" class="w-36 font-mono" />
        </div>
      </UFormField>
      <UFormField :label="t('proxyPage.cond.online')">
        <div class="flex items-center gap-1">
          <UInput v-model.number="entry.minOnline" type="number" :min="0" :placeholder="t('proxyPage.min')" class="w-24" />
          <span class="text-muted">–</span>
          <UInput v-model.number="entry.maxOnline" type="number" :min="0" :placeholder="t('proxyPage.max')" class="w-24" />
        </div>
      </UFormField>
      <UFormField :label="t('proxyPage.cond.version')" :description="t('proxyPage.cond.versionHint')">
        <div class="flex items-center gap-1">
          <UInput v-model="entry.minVersion" :placeholder="t('proxyPage.min')" class="w-24 font-mono" />
          <span class="text-muted">–</span>
          <UInput v-model="entry.maxVersion" :placeholder="t('proxyPage.max')" class="w-24 font-mono" />
        </div>
      </UFormField>
      <UFormField :label="t('proxyPage.cond.hosts')" :description="t('proxyPage.cond.hostsHint')" class="sm:col-span-2">
        <UInput :model-value="hostsText" placeholder="play.example.net, *.example.org" class="w-full font-mono" @update:model-value="setHosts" />
      </UFormField>
      <UFormField :label="t('proxyPage.cond.if')" :description="t('proxyPage.cond.ifHint')" :error="bad.includes('if') ? t('proxyPage.cond.ifBad') : undefined" class="sm:col-span-2">
        <UInput v-model="entry.if" placeholder="event_running && players>5" class="w-full font-mono" />
      </UFormField>
      <UFormField :label="t('proxyPage.cond.priority')" :description="t('proxyPage.cond.priorityHint')" class="sm:col-span-2">
        <UInput v-model.number="entry.priority" type="number" placeholder="0" class="w-24" />
      </UFormField>
    </div>
  </div>
</template>

<script setup lang="ts">
// Editor of the conditions of one server list entry (a text or an icon); changes the entry in place.
import { DAYS, describe, invalid, priority, type Conditions } from '~/utils/serverList'

const props = defineProps<{ entry: Conditions }>()
const { t } = useT()
const open = ref(false)
const entry = computed(() => props.entry as Record<string, any>)
const summary = computed(() => describe(props.entry))
const prio = computed(() => priority(props.entry))
const bad = computed(() => invalid(props.entry))

function hasDay (d: string) { return (props.entry.days || []).map(x => x.toLowerCase()).includes(d) }
function toggleDay (d: string) {
  const cur = new Set((props.entry.days || []).map(x => x.toLowerCase()))
  if (cur.has(d)) cur.delete(d)
  else cur.add(d)
  const days = DAYS.filter(x => cur.has(x))
  if (days.length) entry.value.days = days
  else delete entry.value.days
}
function timePart (i: 0 | 1): string {
  const m = /^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/.exec(String(props.entry.time || '').trim())
  const v = m ? m[i + 1]! : ''
  if (!v) return ''
  return v === '24:00' ? '00:00' : v.padStart(5, '0')
}
function clearTime () { delete entry.value.time }
function setTime (i: 0 | 1, x: string) {
  const parts = [timePart(0), timePart(1)]
  parts[i] = x
  if (!parts[0] && !parts[1]) { delete entry.value.time; return }
  entry.value.time = `${parts[0] || '00:00'}-${parts[1] || '00:00'}`
}
// the address list is typed as text ("a.net, b.net"): kept as typed while it means the same list
const parseHosts = (x: string) => x.split(/[,\s]+/).map(s => s.trim()).filter(Boolean)
const hostsText = ref((props.entry.hosts || []).join(', '))
watch(() => props.entry.hosts, (h) => {
  if (JSON.stringify(parseHosts(hostsText.value)) !== JSON.stringify(h || [])) hostsText.value = (h || []).join(', ')
})
function setHosts (x: string) {
  hostsText.value = x
  const l = parseHosts(x)
  if (l.length) entry.value.hosts = l
  else delete entry.value.hosts
}
</script>
