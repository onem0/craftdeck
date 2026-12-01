<template>
  <UDashboardPanel id="proxy">
    <template #header>
      <UDashboardNavbar :title="t('proxyPage.title')">
        <template #leading><UDashboardSidebarCollapse /></template>
        <template #right>
          <UButton icon="i-lucide-save" :label="t('common.save')" :disabled="!dirty || invalidCount > 0" :title="invalidCount ? t('proxyPage.fixFirst') : undefined" :loading="saving" @click="save" />
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <UAlert v-if="mod === null" color="warning" variant="subtle" icon="i-lucide-triangle-alert" :title="t('proxyPage.noBridge')" />
      <div v-else-if="mod" class="space-y-4">
        <UTabs v-model="tab" :items="tabs" class="w-full" />

        <!-- maintenance -->
        <div v-if="tab === 'maintenance'" class="grid gap-4 xl:grid-cols-2">
          <UCard>
            <template #header><div class="font-semibold">{{ t('proxyPage.maintenance') }}</div></template>
            <div class="space-y-3">
              <USwitch :model-value="cloudData?.maintenance" :label="t('proxyPage.networkMaintenance')" :description="t('proxyPage.networkMaintenanceHint')" @update:model-value="setNetworkMaintenance" />
              <div class="text-sm font-medium">{{ t('proxyPage.groupMaintenance') }}</div>
              <div class="flex flex-wrap gap-3">
                <USwitch v-for="g in cloudData?.groups || []" :key="g.name" :model-value="g.maintenance" :label="g.name" @update:model-value="(on: boolean) => setGroupMaintenance(g.name, on)" />
              </div>
              <UFormField :label="t('proxyPage.bypassPermission')"><UInput v-model="v['maintenance.bypass-permission']" class="w-full font-mono" /></UFormField>
              <UFormField :label="t('proxyPage.bypassPlayers')" :description="t('proxyPage.onePerLine')"><UTextarea :model-value="(v['maintenance.bypass-players'] || []).join('\n')" :rows="3" class="w-full font-mono" @update:model-value="(x: string) => v['maintenance.bypass-players'] = x.split('\n').map(s => s.trim()).filter(Boolean)" /></UFormField>
            </div>
          </UCard>
          <UCard>
            <template #header><div class="font-semibold">{{ t('proxyPage.maintenanceTexts') }}</div></template>
            <div class="space-y-3">
              <UFormField :label="t('proxyPage.kick')"><UTextarea v-model="v['maintenance.kick']" :rows="2" class="w-full font-mono" /></UFormField>
              <UFormField :label="t('proxyPage.denied')"><UInput v-model="v['maintenance.denied']" class="w-full font-mono" /></UFormField>
              <UFormField :label="t('proxyPage.motdLine1')"><UInput v-model="v['maintenance.motd-line1']" class="w-full font-mono" /></UFormField>
              <UFormField :label="t('proxyPage.motdLine2')"><UInput v-model="v['maintenance.motd-line2']" class="w-full font-mono" /></UFormField>
              <UFormField :label="t('proxyPage.versionText')" :description="t('proxyPage.versionTextMaint')"><UInput v-model="v['maintenance.version-text']" class="w-full font-mono" /></UFormField>
              <UFormField v-if="advanced" :label="t('proxyPage.maintenanceIcon')" :description="t('proxyPage.maintenanceIconHint')">
                <IconPicker v-model="v['maintenance.icon']" :none-label="t('proxyPage.usualIcon')" />
              </UFormField>
              <ServerListPreview :line1="v['maintenance.motd-line1']" :line2="v['maintenance.motd-line2']" :version="v['maintenance.version-text']" :icon="iconUrl(v['maintenance.icon']) || normalIconUrl" :values="values" />
            </div>
          </UCard>
        </div>

        <!-- server list -->
        <div v-if="tab === 'motd'" class="space-y-4">
          <UAlert v-if="!advanced" color="warning" variant="subtle" icon="i-lucide-triangle-alert" :title="t('proxyPage.oldBridge')" :description="t('proxyPage.oldBridgeHint')" />

          <UCard>
            <template #header>
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="font-semibold">{{ t('proxyPage.preview') }}</div>
                <USwitch v-model="v['motd.enabled']" :label="t('proxyPage.motdEnabled')" />
              </div>
            </template>
            <div class="grid gap-6 lg:grid-cols-2">
              <div class="space-y-3">
                <ServerListPreview large :line1="shown.line1" :line2="shown.line2" :version="shown.version" :icon="shown.icon" :values="values" />
                <div v-if="simMaint" class="text-sm text-muted">{{ t('proxyPage.showsMaintenance') }}</div>
                <div v-else class="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                  <div class="flex items-center gap-1">
                    <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-chevron-left" :disabled="textCand.length < 2" :title="t('proxyPage.previous')" @click="textStep--" />
                    <span class="text-muted">{{ textCand.length ? t(textCand.length > 1 ? 'proxyPage.textOf' : 'proxyPage.textOnly', { n: textCand.indexOf(textShown) + 1, total: textCand.length, name: entryName(texts[textShown], textShown, 'text') }) : t('proxyPage.noTextNow') }}</span>
                    <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-chevron-right" :disabled="textCand.length < 2" :title="t('proxyPage.next')" @click="textStep++" />
                  </div>
                  <div v-if="advanced" class="flex items-center gap-1">
                    <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-chevron-left" :disabled="iconCand.length < 2 || pinned" :title="t('proxyPage.previous')" @click="iconStep--" />
                    <span class="text-muted">{{ pinned ? t('proxyPage.iconPinned') : iconCand.length ? t(iconCand.length > 1 ? 'proxyPage.iconOf' : 'proxyPage.iconOnly', { n: iconCand.indexOf(iconShown) + 1, total: iconCand.length, name: entryName(icons[iconShown], iconShown, 'icon') }) : t('proxyPage.noIconNow') }}</span>
                    <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-chevron-right" :disabled="iconCand.length < 2 || pinned" :title="t('proxyPage.next')" @click="iconStep++" />
                  </div>
                </div>
                <UAlert v-if="!v['motd.enabled']" color="neutral" variant="subtle" icon="i-lucide-eye-off" :description="t('proxyPage.motdOff')" />
              </div>
              <div>
                <div class="mb-2 text-sm font-medium">{{ t('proxyPage.sim.title') }}</div>
                <div class="grid gap-3 sm:grid-cols-2">
                  <UFormField :label="t('proxyPage.sim.when')">
                    <div class="flex items-center gap-1">
                      <UInput v-model="simNow" type="datetime-local" class="w-full" />
                      <UButton v-if="simNow" size="xs" color="neutral" variant="ghost" :label="t('proxyPage.sim.now')" @click="simNow = ''" />
                    </div>
                  </UFormField>
                  <UFormField :label="t('proxyPage.sim.online')">
                    <UInput v-model.number="simOnline" type="number" :min="0" :placeholder="t('proxyPage.sim.current', { n: liveOnline })" class="w-full" />
                  </UFormField>
                  <UFormField v-if="advanced" :label="t('proxyPage.sim.host')">
                    <UInput v-model="simHost" placeholder="play.example.net" class="w-full font-mono" />
                  </UFormField>
                  <UFormField v-if="advanced" :label="t('proxyPage.sim.version')">
                    <UInput v-model="simVersion" placeholder="1.21.4" class="w-full font-mono" />
                  </UFormField>
                  <USwitch v-model="simMaint" :label="t('proxyPage.sim.maintenance')" class="sm:col-span-2" />
                </div>
                <div class="mt-2 text-xs text-muted">{{ t('proxyPage.sim.hint', { zone: zone || t('proxyPage.browserZone') }) }}</div>
              </div>
            </div>
          </UCard>

          <div class="grid items-start gap-4 xl:grid-cols-5">
            <!-- texts -->
            <UCard class="xl:col-span-3">
              <template #header>
                <div class="flex items-center justify-between gap-2">
                  <div>
                    <div class="font-semibold">{{ t('proxyPage.texts') }}</div>
                    <div class="text-xs text-muted">{{ t('proxyPage.textsHint') }}</div>
                  </div>
                  <UButton size="sm" color="neutral" variant="soft" icon="i-lucide-plus" :label="t('proxyPage.addText')" @click="texts.push({ line1: '', line2: '' })" />
                </div>
              </template>
              <div class="space-y-3">
                <div v-for="(x, i) in texts" :key="keyOf(x)" class="space-y-2 rounded-lg border p-3" :class="i === textShown && !simMaint ? 'border-primary/60' : 'border-default'">
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="text-sm font-semibold text-muted tabular-nums">#{{ i + 1 }}</span>
                    <UInput v-model="x.name" :placeholder="t('proxyPage.entryName')" size="sm" variant="ghost" class="min-w-32 flex-1" />
                    <UBadge v-bind="state(texts, textCand, textShown, i)" variant="subtle" size="sm" />
                    <USwitch v-if="advanced" :model-value="x.enabled !== false" size="sm" :title="t('proxyPage.enabled')" @update:model-value="(on: boolean) => setEnabled(x, on)" />
                    <div class="flex">
                      <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-arrow-up" :disabled="i === 0" :title="t('proxyPage.moveUp')" @click="move(texts, i, -1)" />
                      <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-arrow-down" :disabled="i === texts.length - 1" :title="t('proxyPage.moveDown')" @click="move(texts, i, 1)" />
                      <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-copy" :title="t('proxyPage.duplicate')" @click="texts.splice(i + 1, 0, clone(x))" />
                      <UButton size="xs" color="error" variant="ghost" icon="i-lucide-trash-2" :title="t('common.delete')" @click="texts.splice(i, 1)" />
                    </div>
                  </div>
                  <div class="grid gap-2 lg:grid-cols-2">
                    <div class="space-y-2">
                      <UInput v-model="x.line1" :placeholder="t('proxyPage.line1')" class="w-full font-mono" />
                      <UInput v-model="x.line2" :placeholder="t('proxyPage.line2')" class="w-full font-mono" />
                    </div>
                    <ServerListPreview :line1="x.line1" :line2="x.line2" :version="x.version || v['motd.version-text']" :icon="iconUrl(x.icon) || normalIconUrl" :values="values" />
                  </div>
                  <template v-if="advanced">
                    <ServerListConditions :entry="x" />
                    <div>
                      <UButton size="xs" color="neutral" variant="link" :icon="more.has(x) ? 'i-lucide-chevron-up' : 'i-lucide-plus'" :label="t('proxyPage.extras') + (extrasCount(x) ? ` (${extrasCount(x)})` : '')" @click="toggleMore(x)" />
                      <div v-if="more.has(x)" class="mt-2 grid gap-3 rounded-md border border-default bg-elevated/40 p-3 sm:grid-cols-2">
                        <UFormField :label="t('proxyPage.ownIcon')" :description="t('proxyPage.ownIconHint')">
                          <IconPicker v-model="x.icon" :none-label="t('proxyPage.iconRotation')" />
                        </UFormField>
                        <UFormField :label="t('proxyPage.ownVersion')" :description="t('proxyPage.ownVersionHint')">
                          <UInput v-model="x.version" class="w-full font-mono" />
                        </UFormField>
                        <UFormField :label="t('proxyPage.ownHover')" :description="t('proxyPage.ownHoverHint')" class="sm:col-span-2">
                          <UTextarea :model-value="(x.hover || []).join('\n')" :rows="2" autoresize class="w-full font-mono" @update:model-value="(s: string) => x.hover = s.split('\n')" />
                        </UFormField>
                      </div>
                    </div>
                  </template>
                  <UInput v-else v-model="x.if" :placeholder="t('proxyPage.condition')" class="w-full font-mono" />
                </div>
                <div v-if="!texts.length" class="rounded-lg border border-dashed border-default p-4 text-center text-sm text-muted">{{ t('proxyPage.noTexts') }}</div>
              </div>
            </UCard>

            <div class="space-y-4 xl:col-span-2">
              <!-- icons -->
              <UCard v-if="advanced" :class="dragging ? 'ring-2 ring-primary' : ''" @dragover.prevent="dragging = true" @dragleave.self="dragging = false" @drop.prevent="dropIcons">
                <template #header>
                  <div class="flex items-center justify-between gap-2">
                    <div>
                      <div class="font-semibold">{{ t('proxyPage.icons') }}</div>
                      <div class="text-xs text-muted">{{ t('proxyPage.iconsHint') }}</div>
                    </div>
                    <IconPicker mode="add" @add="addIcons">
                      <UButton size="sm" color="neutral" variant="soft" icon="i-lucide-image-plus" :label="t('proxyPage.addIcon')" />
                    </IconPicker>
                  </div>
                </template>
                <div class="space-y-2">
                  <div v-for="(x, i) in icons" :key="keyOf(x)" class="space-y-2 rounded-lg border p-2.5" :class="i === iconShown && !pinned && !simMaint ? 'border-primary/60' : 'border-default'">
                    <div class="flex items-center gap-2">
                      <img v-if="iconUrl(x.icon)" :src="iconUrl(x.icon)" :alt="x.name || ''" class="size-12 shrink-0 rounded [image-rendering:pixelated]">
                      <div v-else class="flex size-12 shrink-0 items-center justify-center rounded bg-elevated" :title="t('proxyPage.missingIcon')"><UIcon name="i-lucide-image-off" class="size-5 text-muted" /></div>
                      <div class="min-w-0 flex-1 space-y-1">
                        <UInput v-model="x.name" :placeholder="library.byId.value[x.icon]?.name || t('proxyPage.entryName')" size="sm" variant="ghost" class="w-full" />
                        <div class="flex flex-wrap items-center gap-1.5 px-2">
                          <UBadge v-bind="state(icons, iconCand, pinned ? -1 : iconShown, i)" variant="subtle" size="sm" />
                        </div>
                      </div>
                      <USwitch :model-value="x.enabled !== false" size="sm" :title="t('proxyPage.enabled')" @update:model-value="(on: boolean) => setEnabled(x, on)" />
                      <div class="flex flex-col">
                        <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-arrow-up" :disabled="i === 0" :title="t('proxyPage.moveUp')" @click="move(icons, i, -1)" />
                        <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-arrow-down" :disabled="i === icons.length - 1" :title="t('proxyPage.moveDown')" @click="move(icons, i, 1)" />
                      </div>
                      <UButton size="xs" color="error" variant="ghost" icon="i-lucide-trash-2" :title="t('proxyPage.removeIcon')" @click="icons.splice(i, 1)" />
                    </div>
                    <ServerListConditions :entry="x" />
                  </div>
                  <div v-if="!icons.length" class="rounded-lg border border-dashed border-default p-4 text-center text-sm text-muted">{{ t('proxyPage.noIconEntries') }}</div>
                </div>
              </UCard>

              <!-- options -->
              <UCard>
                <template #header><div class="font-semibold">{{ t('proxyPage.listOptions') }}</div></template>
                <div class="space-y-3">
                  <UFormField :label="t('proxyPage.mode')">
                    <div class="flex flex-wrap items-center gap-2">
                      <USelect v-model="v['motd.mode']" :items="modeItems" class="w-56" />
                      <template v-if="v['motd.mode'] === 'rotate'"><UInput v-model.number="v['motd.rotate-seconds']" type="number" :min="1" class="w-20" /><span class="text-sm text-muted">{{ t('proxyPage.seconds') }}</span></template>
                    </div>
                  </UFormField>
                  <UFormField v-if="advanced" :label="t('proxyPage.iconMode')">
                    <div class="flex flex-wrap items-center gap-2">
                      <USelect v-model="v['motd.icon-mode']" :items="modeItems" class="w-56" />
                      <template v-if="v['motd.icon-mode'] === 'rotate'"><UInput v-model.number="v['motd.icon-seconds']" type="number" :min="1" class="w-20" /><span class="text-sm text-muted">{{ t('proxyPage.seconds') }}</span></template>
                    </div>
                  </UFormField>
                  <div class="text-xs text-muted">{{ t('proxyPage.modeHint') }}</div>
                  <UFormField v-if="advanced" :label="t('proxyPage.timezone')" :description="t('proxyPage.timezoneHint')">
                    <div class="flex items-center gap-1">
                      <USelectMenu v-model="v['motd.timezone']" :items="zones" :placeholder="t('proxyPage.proxyZone', { zone: proxyZone || '?' })" class="w-64" />
                      <UButton v-if="v['motd.timezone']" size="xs" color="neutral" variant="ghost" icon="i-lucide-x" :title="t('proxyPage.clear')" @click="v['motd.timezone'] = ''" />
                    </div>
                  </UFormField>
                  <UFormField :label="t('proxyPage.versionText')" :description="t('proxyPage.versionTextHint')"><UInput v-model="v['motd.version-text']" class="w-full font-mono" /></UFormField>
                  <UFormField :label="t('proxyPage.maxPlayers')"><UInput v-model.number="v['motd.max-players']" type="number" :min="0" class="w-28" /></UFormField>
                  <USwitch v-model="v['motd.hover']" :label="t('proxyPage.hover')" />
                  <UFormField v-if="v['motd.hover']" :label="t('proxyPage.hoverLines')" :description="t('proxyPage.hoverLinesHint')"><UTextarea :model-value="(v['motd.hover-lines'] || []).join('\n')" :rows="3" class="w-full font-mono" @update:model-value="(x: string) => v['motd.hover-lines'] = x.split('\n').filter(Boolean)" /></UFormField>
                </div>
              </UCard>
            </div>
          </div>
        </div>

        <!-- tab list -->
        <div v-if="tab === 'tablist'" class="grid gap-4 xl:grid-cols-2">
          <UCard>
            <template #header>
              <div class="flex items-center justify-between gap-2">
                <div class="font-semibold">{{ t('proxyPage.tablist') }}</div>
                <USwitch v-model="v['tablist.enabled']" :label="t('proxyPage.tablistEnabled')" />
              </div>
            </template>
            <div class="space-y-3">
              <UFormField :label="t('proxyPage.headerFrames')" :description="t('proxyPage.framesHint')"><UTextarea :model-value="frames('tablist.header')" :rows="4" class="w-full font-mono" @update:model-value="(x: string) => setFrames('tablist.header', x)" /></UFormField>
              <UFormField :label="t('proxyPage.footerFrames')"><UTextarea :model-value="frames('tablist.footer')" :rows="4" class="w-full font-mono" @update:model-value="(x: string) => setFrames('tablist.footer', x)" /></UFormField>
              <UFormField :label="t('proxyPage.interval')"><UInput v-model.number="v['tablist.interval-ms']" type="number" :min="250" class="w-32" /></UFormField>
              <UFormField :label="t('proxyPage.perGroup')" :description="t('proxyPage.perGroupHint')"><UTextarea :model-value="JSON.stringify(v['tablist.groups'] || {}, null, 2)" :rows="5" class="w-full font-mono" @update:model-value="setGroups" /></UFormField>
            </div>
          </UCard>
          <UCard>
            <template #header><div class="font-semibold">{{ t('proxyPage.preview') }}</div></template>
            <div class="rounded bg-[#1d1d1d] p-4 text-center font-mono text-sm text-white">
              <div v-html="miniMessageToHtml(firstFrame('tablist.header'), values)" />
              <div class="my-3 text-xs text-gray-400">Steve · Alex · …</div>
              <div v-html="miniMessageToHtml(firstFrame('tablist.footer'), values)" />
            </div>
          </UCard>
        </div>

        <!-- placeholders -->
        <UCard v-if="tab === 'placeholders'">
          <div class="mb-2 text-sm text-muted">{{ t('proxyPage.placeholdersHint') }}</div>
          <div class="flex flex-wrap gap-2">
            <UBadge v-for="p in ph?.builtin || []" :key="p" variant="subtle" :label="`{${p}}`" />
          </div>
          <table v-if="ph && Object.keys(ph.network).length" class="mt-4 min-w-full text-sm">
            <thead><tr class="text-left text-muted"><th class="px-2 py-1">{{ t('proxyPage.fromPlugins') }}</th><th class="px-2 py-1">{{ t('proxyPage.currentValue') }}</th></tr></thead>
            <tbody><tr v-for="(val, k) in ph.network" :key="k" class="border-t border-default"><td class="px-2 py-1 font-mono">{{ '{' + k + '}' }}</td><td class="px-2 py-1">{{ val }}</td></tr></tbody>
          </table>
          <div class="mt-4 text-xs text-muted">{{ t('proxyPage.conditionPlaceholders') }}</div>
        </UCard>
      </div>
      <div v-else class="text-muted">{{ t('common.loading') }}</div>
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
import { candidates, cleanEntry, failing, invalid, momentIn, parseMoment, rotateIndex, type Ctx, type IconEntry, type TextEntry } from '~/utils/serverList'

const { t } = useT()
const { get, put } = useApi()
const toast = useToast()
const library = useIconLibrary()
const tab = ref('motd')
const tabs = computed(() => [
  { label: t('proxyPage.serverList'), value: 'motd', icon: 'i-lucide-list' },
  { label: t('proxyPage.tablist'), value: 'tablist', icon: 'i-lucide-table' },
  { label: t('proxyPage.maintenance'), value: 'maintenance', icon: 'i-lucide-construction' },
  { label: t('proxyPage.placeholders'), value: 'placeholders', icon: 'i-lucide-braces' }
])
const mod = ref<any>(undefined)
const stored = ref<Record<string, any>>({})
const v = reactive<Record<string, any>>({})
const cloudData = ref<any>(null)
const ph = ref<any>(null)
const saving = ref(false)
const original = ref('')
const fieldKeys = ref<Set<string>>(new Set())
/** the bridge knows icons and conditions (bridges before 0.9 do not) */
const advanced = computed(() => fieldKeys.value.has('motd.icons'))

function asList (x: unknown): any[] {
  if (typeof x === 'string') { try { x = JSON.parse(x) } catch { return [] } }
  return Array.isArray(x) ? x.filter(e => e && typeof e === 'object') : []
}

async function load () {
  try { mod.value = await get('/modules/bridge') } catch { mod.value = null; return }
  stored.value = mod.value.values?.network || {}
  const known = new Set<string>()
  for (const sec of mod.value.descriptor.schema.sections) {
    for (const f of sec.fields) {
      known.add(f.key)
      v[f.key] = clone(f.key in stored.value ? stored.value[f.key] : f.default)
    }
  }
  fieldKeys.value = known
  v['motd.variants'] = asList(v['motd.variants'])
  if (known.has('motd.icons')) v['motd.icons'] = asList(v['motd.icons'])
  original.value = JSON.stringify(v)
  cloudData.value = await get('/cloud').catch(() => null)
  ph.value = await get('/proxy/placeholders').catch(() => null)
  if (known.has('motd.icons')) await library.refresh()
}
onMounted(load)
const dirty = computed(() => JSON.stringify(v) !== original.value)

const texts = computed<TextEntry[]>(() => v['motd.variants'] || [])
const icons = computed<IconEntry[]>(() => v['motd.icons'] || [])
const invalidCount = computed(() => [...texts.value, ...icons.value].filter(e => invalid(e).length).length)

// stable keys for the entries (they can be moved), never stored
const keys = new WeakMap<object, number>()
let nextKey = 1
function keyOf (o: object): number {
  if (!keys.has(o)) keys.set(o, nextKey++)
  return keys.get(o)!
}
const more = reactive(new WeakSet<object>())
function toggleMore (o: object) { if (more.has(o)) more.delete(o); else more.add(o) }
function extrasCount (x: TextEntry): number { return [x.icon, x.version, (x.hover || []).some(l => l.trim()) ? 1 : ''].filter(Boolean).length }
function move (list: any[], i: number, d: number) { const [x] = list.splice(i, 1); list.splice(i + d, 0, x) }
function setEnabled (x: Record<string, any>, on: boolean) { if (on) delete x.enabled; else x.enabled = false }
function addIcons (ids: string[]) { for (const id of ids) icons.value.push({ icon: id }) }
const dragging = ref(false)
async function dropIcons (e: DragEvent) {
  dragging.value = false
  if (e.dataTransfer?.files.length) addIcons(await library.add(e.dataTransfer.files))
}
function iconUrl (id?: string): string | undefined { return id ? library.byId.value[id]?.url : undefined }
function entryName (e: any, i: number, kind: 'text' | 'icon'): string {
  return e?.name || (kind === 'icon' && e ? library.byId.value[e.icon]?.name : '') || `#${i + 1}`
}

// ---------------------------------------------------------------- preview and simulation

const simNow = ref('')
const simOnline = ref<number | ''>('')
const simHost = ref('')
const simVersion = ref('')
const simMaint = ref(false)
const textStep = ref(0)
const iconStep = ref(0)
const tick = ref(Date.now())
let timer: ReturnType<typeof setInterval> | null = null
onMounted(() => { timer = setInterval(() => { tick.value = Date.now() }, 1000) })
onBeforeUnmount(() => { if (timer) clearInterval(timer) })
watch(() => cloudData.value?.maintenance, (m) => { simMaint.value = !!m })

const proxyZone = computed<string>(() => {
  for (const st of Object.values(mod.value?.status || {}) as any[]) if (st?.values?.['time zone']) return String(st.values['time zone'])
  return ''
})
const zone = computed(() => v['motd.timezone'] || proxyZone.value)
const zones = computed<string[]>(() => { try { return (Intl as any).supportedValuesOf('timeZone') } catch { return [] } })
const liveOnline = computed(() => cloudData.value?.services?.reduce((n: number, s: any) => n + (s.players || 0), 0) ?? 0)
const values = computed<Record<string, string>>(() => ({
  online: String(simOnline.value === '' ? liveOnline.value : simOnline.value), max: String(v['motd.max-players'] || 100),
  version: simVersion.value || '26.3', player: 'Steve', server: 'lobby-1', group: 'lobby', ping: '24', group_online: '3', proxy: 'proxy', services: '3',
  ...(ph.value?.network || {})
}))
const ctx = computed<Ctx>(() => {
  const vals = values.value
  return {
    now: (simNow.value && parseMoment(simNow.value)) || momentIn(new Date(tick.value), zone.value),
    online: Number(vals.online), host: simHost.value, version: simVersion.value.trim(),
    placeholder: n => vals[n] ?? ''
  }
})
const nowMs = computed(() => (simNow.value ? Date.parse(simNow.value) || tick.value : tick.value))
const modeItems = computed(() => [
  { label: t('proxyPage.modeRotate'), value: 'rotate' }, { label: t('proxyPage.modeSequence'), value: 'sequence' }, { label: t('proxyPage.modeRandom'), value: 'random' }
])
function pick (cand: number[], mode: string, seconds: number, step: number): number {
  if (!cand.length) return -1
  const base = mode === 'rotate' ? rotateIndex(cand.length, Number(seconds) || 10, nowMs.value) : 0
  return cand[(((base + step) % cand.length) + cand.length) % cand.length]!
}
const textCand = computed(() => (advanced.value ? candidates(texts.value, ctx.value) : texts.value.map((_, i) => i)))
const textShown = computed(() => pick(textCand.value, v['motd.mode'], v['motd.rotate-seconds'], textStep.value))
const iconCand = computed(() => (advanced.value ? candidates(icons.value, ctx.value) : []))
const iconShown = computed(() => pick(iconCand.value, v['motd.icon-mode'], v['motd.icon-seconds'], iconStep.value))
const pinned = computed(() => !!iconUrl(texts.value[textShown.value]?.icon))
const normalIconUrl = computed(() => iconUrl(icons.value[iconShown.value]?.icon))
const shown = computed(() => {
  if (simMaint.value) {
    return { line1: v['maintenance.motd-line1'], line2: v['maintenance.motd-line2'], version: v['maintenance.version-text'], icon: iconUrl(v['maintenance.icon']) || (v['motd.enabled'] ? normalIconUrl.value : undefined) }
  }
  const x = texts.value[textShown.value]
  return { line1: x?.line1 || '', line2: x?.line2 || '', version: x?.version || v['motd.version-text'], icon: iconUrl(x?.icon) || normalIconUrl.value }
})

/** Badge of an entry: shown now, takes turns, outranked, not now (why), switched off, wrongly written. */
function state (list: any[], cand: number[], shownIndex: number, i: number) {
  const e = list[i]
  const bad = invalid(e)
  if (bad.length) return { color: 'error' as const, label: t('proxyPage.state.invalid'), title: bad.map(k => t(`proxyPage.bad.${k}`)).join(' · ') }
  if (!advanced.value) return { color: 'neutral' as const, label: t('proxyPage.state.inTurn') }
  const f = failing(e, ctx.value)
  if (f.includes('enabled')) return { color: 'neutral' as const, label: t('proxyPage.state.off') }
  if (f.length) return { color: 'neutral' as const, label: t('proxyPage.state.notNow'), title: [...new Set(f)].map(k => t(`proxyPage.why.${k}`)).join(' · ') }
  if (!cand.includes(i)) return { color: 'warning' as const, label: t('proxyPage.state.outranked'), title: t('proxyPage.state.outrankedHint') }
  if (i === shownIndex && !simMaint.value) return { color: 'success' as const, label: t('proxyPage.state.shown') }
  return { color: 'info' as const, label: t('proxyPage.state.inTurn') }
}

// ---------------------------------------------------------------- tab list

function frames (k: string) { const f = v[k]; return Array.isArray(f) ? f.join('\n---\n') : String(f || '') }
function setFrames (k: string, x: string) { v[k] = x.split(/\n---\n/).map(s => s.replace(/\n/g, '\\n')).filter(s => s.length) }
function firstFrame (k: string) { const f = v[k]; return Array.isArray(f) ? (f[0] || '') : String(f || '') }
function setGroups (x: string) { try { v['tablist.groups'] = JSON.parse(x || '{}') } catch {} }

// ---------------------------------------------------------------- save

async function save () {
  saving.value = true
  try {
    const out: Record<string, any> = clone(v)
    out['motd.variants'] = texts.value.map(e => (advanced.value ? cleanEntry(e, ['line1', 'line2']) : { line1: e.line1 || '', line2: e.line2 || '', ...(e.if ? { if: e.if } : {}) }))
    if (advanced.value) out['motd.icons'] = icons.value.filter(e => e.icon).map(e => cleanEntry(e))
    // only keys that differ from the defaults are stored
    const changed: Record<string, any> = {}
    for (const sec of mod.value.descriptor.schema.sections) {
      for (const f of sec.fields) {
        const same = JSON.stringify(out[f.key]) === JSON.stringify(f.default)
        if (same && f.key in stored.value) changed[f.key] = null
        else if (!same && JSON.stringify(out[f.key]) !== JSON.stringify(stored.value[f.key])) changed[f.key] = out[f.key]
      }
    }
    await put('/modules/bridge/settings', { scope: 'network', scopeId: '', values: changed })
    toast.add({ title: t('modules.saved'), color: 'success' })
    await load()
  } catch {} finally { saving.value = false }
}
async function setNetworkMaintenance (on: boolean) {
  try { await put('/cloud/maintenance', { enabled: on }); cloudData.value = await get('/cloud') } catch {}
}
async function setGroupMaintenance (g: string, on: boolean) {
  try { await put(`/cloud/groups/${g}`, { maintenance: on }); cloudData.value = await get('/cloud') } catch {}
}
</script>
