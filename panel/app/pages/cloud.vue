<template>
  <UDashboardPanel id="cloud">
    <template #header>
      <UDashboardNavbar :title="t('cloud.title')">
        <template #leading><UDashboardSidebarCollapse /></template>
        <template #right>
          <USwitch v-if="data" :model-value="data.maintenance" :label="t('cloud.maintenance')" @update:model-value="setMaintenance" />
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <div v-if="data" class="space-y-4">
        <UAlert v-if="!data.proxyRunning" color="neutral" variant="subtle" icon="i-lucide-info" :description="t('cloud.noNetwork')" />
        <UTabs v-model="tab" :items="tabs" class="w-full" />

        <!-- services -->
        <UCard v-if="tab === 'services'">
          <div class="overflow-x-auto">
            <table class="min-w-full text-sm">
              <thead>
                <tr class="text-left text-muted">
                  <th class="px-2 py-1">{{ t('cloud.services') }}</th><th class="px-2 py-1">{{ t('cloud.task') }}</th><th class="px-2 py-1">{{ t('cloud.state') }}</th>
                  <th class="px-2 py-1">{{ t('cloud.desired') }}</th><th class="px-2 py-1">{{ t('cloud.port') }}</th><th class="px-2 py-1">{{ t('cloud.players') }}</th><th class="px-2 py-1" />
                </tr>
              </thead>
              <tbody>
                <tr v-for="s in data.services" :key="s.id" class="border-t border-default">
                  <td class="px-2 py-1"><NuxtLink :to="`/servers/${s.id}`" class="font-medium hover:underline">{{ s.id }}</NuxtLink> <span class="text-xs text-muted">{{ s.dynamic ? t('cloud.dynamic') : t('cloud.static') }} · {{ s.node }}</span></td>
                  <td class="px-2 py-1">{{ s.task }}</td>
                  <td class="px-2 py-1"><UBadge :color="stateColor(s.state)" variant="subtle" :label="s.state" /></td>
                  <td class="px-2 py-1 text-muted">{{ s.desired }}</td>
                  <td class="px-2 py-1">{{ s.port }}</td>
                  <td class="px-2 py-1">{{ s.players }}</td>
                  <td class="px-2 py-1">
                    <div class="flex justify-end gap-1">
                      <UButton v-if="s.state === 'stopped' || s.state === 'crashed'" size="xs" variant="soft" icon="i-lucide-play" :loading="busy === s.id" @click="svc(s, 'start')" />
                      <UButton v-if="s.state === 'running' || s.state === 'starting'" size="xs" color="neutral" variant="soft" icon="i-lucide-rotate-cw" :loading="busy === s.id" @click="svc(s, 'restart')" />
                      <UButton v-if="s.state === 'running' || s.state === 'starting'" size="xs" color="warning" variant="soft" icon="i-lucide-square" :loading="busy === s.id" @click="svc(s, 'stop')" />
                      <UButton v-if="stuck(s)" size="xs" color="error" variant="soft" icon="i-lucide-zap" :title="t('server.forceStop')" :loading="killing === s.id" @click="forceStop(s)" />
                      <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-copy" :title="t('cloud.copyToTemplate')" @click="copyDialog(s)" />
                      <UButton v-if="s.state === 'stopped' && !s.dynamic" size="xs" color="error" variant="ghost" icon="i-lucide-trash-2" @click="svc(s, 'delete')" />
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <template #footer>
            <div class="text-sm font-medium">{{ t('cloud.events') }}</div>
            <div v-for="(e, i) in [...data.events].reverse().slice(0, 12)" :key="i" class="text-xs" :class="e.level === 'warn' ? 'text-warning' : 'text-muted'">{{ new Date(e.t).toLocaleTimeString() }} {{ e.msg }}</div>
          </template>
        </UCard>

        <!-- tasks -->
        <div v-if="tab === 'tasks'" class="space-y-3">
          <UButton icon="i-lucide-plus" :label="t('cloud.newTask')" @click="editTask(null)" />
          <UCard v-for="tk in data.tasks" :key="tk.name">
            <template #header>
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="font-semibold">{{ tk.name }} <span class="text-sm font-normal text-muted">{{ sw.label(tk.type) }} {{ tk.version }} · {{ tk.static ? t('cloud.static') : t('cloud.dynamic') }} · {{ tk.memory }} · {{ tk.groups.join(', ') }}<span v-if="tk.node && tk.node !== 'local'"> · {{ t('cloud.node') }} {{ tk.node }}</span></span></div>
                <div class="flex gap-1">
                  <UBadge v-if="tk.maintenance" color="warning" variant="subtle" :label="t('cloud.maintenanceOn')" />
                  <UBadge v-if="tk.enabled === false" color="neutral" variant="subtle" :label="t('common.disabled')" />
                  <UButton size="xs" variant="soft" icon="i-lucide-plus" :label="t('cloud.launch')" @click="taskAction(tk, 'launch')" />
                  <UButton size="xs" color="warning" variant="soft" icon="i-lucide-square" :label="t('cloud.stopAll')" @click="taskAction(tk, 'stop-all')" />
                  <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-pencil" :label="t('cloud.edit')" @click="editTask(tk)" />
                </div>
              </div>
            </template>
            <div class="grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div><span class="text-muted">{{ t('cloud.min') }}/{{ t('cloud.max') }}:</span> {{ tk.minServices }}/{{ tk.maxServices }}</div>
              <div><span class="text-muted">{{ t('cloud.services') }}:</span> {{ tk.services.join(', ') || '–' }}</div>
              <div><span class="text-muted">{{ t('cloud.templates') }}:</span> {{ tk.templates.join(', ') || '–' }}</div>
              <div><span class="text-muted">{{ t('cloud.restart') }}:</span> {{ tk.restart?.mode || (tk.static ? 'on-crash' : 'always') }}<span v-if="tk.autoscale?.enabled"> · {{ t('cloud.autoscale') }}</span></div>
            </div>
          </UCard>
        </div>

        <!-- groups -->
        <div v-if="tab === 'groups'" class="space-y-3">
          <UButton icon="i-lucide-plus" :label="t('cloud.newGroup')" @click="editGroup(null)" />
          <UCard v-for="g in data.groups" :key="g.name">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div>
                <span class="font-semibold">{{ g.name }}</span>
                <UBadge v-if="g.fallback" class="ml-2" color="info" variant="subtle" label="fallback" />
                <UBadge v-if="g.maintenance" class="ml-1" color="warning" variant="subtle" :label="t('cloud.maintenanceOn')" />
                <div class="text-sm text-muted">{{ t('cloud.templates') }}: {{ g.templates.join(', ') || '–' }}<span v-if="g.env && Object.keys(g.env).length"> · env: {{ Object.keys(g.env).join(', ') }}</span></div>
              </div>
              <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-pencil" :label="t('cloud.edit')" @click="editGroup(g)" />
            </div>
          </UCard>
        </div>

        <!-- nodes -->
        <div v-if="tab === 'nodes'" class="space-y-3">
          <div class="flex flex-wrap items-center gap-2">
            <UButton icon="i-lucide-plus" :label="t('nodes.add')" @click="openAddNode" />
            <span class="text-xs text-muted">{{ t('nodes.proxyHint') }}</span>
          </div>
          <UCard v-for="n in data.nodes" :key="n.id">
            <template #header>
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="font-semibold">
                  {{ n.name }} <span class="text-sm font-normal text-muted">({{ n.id }}, {{ n.address }})</span>
                  <UBadge v-if="!n.remote" class="ml-2" color="neutral" variant="subtle" :label="t('nodes.thisMachine')" />
                  <UBadge v-else class="ml-2" :color="linkColor(n)" variant="subtle" :label="linkLabel(n)" />
                </div>
                <div v-if="n.remote" class="flex flex-wrap gap-1">
                  <UButton size="xs" variant="soft" icon="i-lucide-download" :label="n.remote.installedAt ? t('nodes.repair') : t('nodes.install')" :loading="nodeBusy === n.id" @click="installNode(n)" />
                  <UButton v-if="n.remote.installedAt" size="xs" color="neutral" variant="soft" icon="i-lucide-plug" :label="t('nodes.reconnect')" @click="reconnectNode(n)" />
                  <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-key-round" :label="t('nodes.key')" @click="showKey(n)" />
                  <UButton size="xs" color="error" variant="ghost" icon="i-lucide-trash-2" :title="t('nodes.remove')" @click="removeNode(n)" />
                </div>
              </div>
            </template>
            <div v-if="n.remote" class="mb-3 space-y-2 text-sm">
              <div class="text-muted">SSH {{ n.remote.serviceUser || n.remote.user }}@{{ n.remote.host }}:{{ n.remote.sshPort }} · {{ n.remote.dir }}<span v-if="n.remote.hostKey"> · {{ t('nodes.hostKey') }} {{ n.remote.hostKey }}</span></div>
              <div v-if="n.link?.host" class="text-muted">
                {{ n.link.host.cpus }} CPUs · RAM {{ n.link.host.memAvailableMb }} / {{ n.link.host.memTotalMb }} MB {{ t('nodes.free') }}<span v-if="n.link.host.diskFreeMb !== null"> · Disk {{ (n.link.host.diskFreeMb / 1024).toFixed(1) }} GB {{ t('nodes.free') }}</span>
                · {{ n.link.latencyMs }} ms · {{ t('nodes.agent') }} {{ n.link.agentBuild }}
              </div>
              <UAlert v-if="n.link?.error && n.link.status !== 'online'" color="error" variant="subtle" icon="i-lucide-circle-alert" :description="n.link.error" />
              <UAlert v-if="!n.remote.installedAt" color="info" variant="subtle" icon="i-lucide-info" :description="t('nodes.notInstalled')" />
            </div>
            <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <UFormField v-if="n.remote" :label="t('nodes.address')" :description="t('nodes.addressShort')"><UInput v-model="n.address" class="font-mono" /></UFormField>
              <UFormField v-if="n.remote" :label="t('nodes.bindAddress')" :description="t('nodes.bindAddressShort')"><UInput v-model="n.bindAddress" :placeholder="n.address === '127.0.0.1' ? '127.0.0.1' : t('nodes.allInterfaces')" class="font-mono" /></UFormField>
              <UFormField :label="t('cloud.ram')" :description="`${t('cloud.usage')}: ${n.usage.usedMb} MB`"><UInput v-model.number="n.ramBudgetMb" type="number" /></UFormField>
              <UFormField :label="`${t('cloud.portRange')} (game)`"><div class="flex gap-1"><UInput v-model.number="n.portRange[0]" type="number" class="w-24" /><UInput v-model.number="n.portRange[1]" type="number" class="w-24" /></div></UFormField>
              <UFormField :label="`${t('cloud.portRange')} (RCON)`"><div class="flex gap-1"><UInput v-model.number="n.rconPortRange[0]" type="number" class="w-24" /><UInput v-model.number="n.rconPortRange[1]" type="number" class="w-24" /></div></UFormField>
              <UFormField :label="`max ${t('cloud.services')}`" :description="`${t('cloud.usage')}: ${n.usage.services}`"><UInput v-model.number="n.maxServices" type="number" /></UFormField>
            </div>
            <div v-if="nodeLog[n.id]?.length" class="mt-3 max-h-64 overflow-auto rounded border border-default bg-elevated/50 p-2 font-mono text-xs">
              <div v-for="(l, i) in nodeLog[n.id]" :key="i">{{ l }}</div>
            </div>
            <template #footer><UButton size="sm" icon="i-lucide-save" :label="t('common.save')" @click="saveNode(n)" /></template>
          </UCard>
        </div>

        <!-- templates -->
        <div v-if="tab === 'templates'" class="grid gap-4 xl:grid-cols-[22rem_minmax(0,1fr)]">
          <UCard>
            <template #header>
              <div class="flex gap-1">
                <UInput v-model="newRef" placeholder="group/name" class="flex-1 font-mono" />
                <USelect :model-value="newFrom || '-'" :items="[{ label: '–', value: '-' }, ...servers.map((s: any) => ({ label: s.id, value: s.id }))]" class="w-28" :title="t('cloud.from')" @update:model-value="(v: any) => { newFrom = v === '-' ? '' : v }" />
                <UButton icon="i-lucide-plus" :disabled="!/^[a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9_.-]*$/.test(newRef)" @click="createTemplate" />
              </div>
            </template>
            <div v-for="tp in templates" :key="tp.ref" class="flex cursor-pointer items-center justify-between gap-2 border-b border-default py-1.5 text-sm" :class="tp.ref === selected ? 'font-semibold' : ''" @click="selected = tp.ref">
              <span class="font-mono">{{ tp.ref }}</span>
              <span class="text-xs text-muted">{{ (tp.bytes / 1048576).toFixed(1) }} MB<span v-if="tp.hasWorld"> · world</span></span>
            </div>
          </UCard>
          <UCard v-if="selected">
            <template #header>
              <div class="flex flex-wrap items-center gap-2">
                <span class="font-mono font-semibold">{{ selected }}</span>
                <span class="text-xs text-muted">{{ templates.find(x => x.ref === selected)?.usedBy.join(', ') }}</span>
                <div class="ml-auto flex flex-wrap gap-1">
                  <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-file-archive" :label="t('cloud.uploadZip')" @click="pick('extract')" />
                  <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-globe" :label="t('cloud.uploadWorld')" @click="pick('world')" />
                  <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-download" :label="t('cloud.download')" :to="`/api/v1/cloud/templates/${selected}/download`" external target="_blank" />
                  <UButton size="xs" color="error" variant="ghost" icon="i-lucide-trash-2" @click="deleteTemplate" />
                </div>
              </div>
            </template>
            <input ref="fileInput" type="file" class="hidden" @change="upload">
            <FileBrowser :key="selected + fbKey" :base="`/cloud/templates/${selected}`" />
          </UCard>
        </div>
      </div>
      <div v-else class="text-muted">{{ error || t('common.loading') }}</div>

      <!-- new remote node -->
      <UModal v-model:open="addNode.open" :title="t('nodes.add')" :ui="{ content: 'max-w-2xl' }">
        <template #body>
          <div v-if="!addNode.created" class="space-y-3">
            <div class="grid gap-2 sm:grid-cols-3">
              <UFormField :label="t('nodes.id')"><UInput v-model="addNode.model.id" placeholder="contabo" class="font-mono" /></UFormField>
              <UFormField :label="t('nodes.host')" class="sm:col-span-2"><UInput v-model="addNode.model.host" placeholder="203.0.113.7" class="font-mono" /></UFormField>
              <UFormField :label="t('nodes.sshPort')"><UInput v-model.number="addNode.model.sshPort" type="number" /></UFormField>
              <UFormField :label="t('nodes.user')" class="sm:col-span-2" :description="t('nodes.userHint')"><UInput v-model="addNode.model.user" class="font-mono" /></UFormField>
              <UFormField :label="t('nodes.address')" class="sm:col-span-3" :description="t('nodes.addressHint')"><UInput v-model="addNode.model.address" :placeholder="addNode.model.host" class="font-mono" /></UFormField>
              <UFormField :label="t('nodes.ram')"><UInput v-model.number="addNode.model.ramBudgetMb" type="number" /></UFormField>
              <UFormField :label="t('nodes.dir')" class="sm:col-span-2"><UInput v-model="addNode.model.dir" class="font-mono" /></UFormField>
            </div>
          </div>
          <div v-else class="space-y-3 text-sm">
            <div>{{ t('nodes.step1', { user: addNode.created.remote.user }) }}</div>
            <div class="flex items-start gap-2">
              <pre class="flex-1 overflow-x-auto whitespace-pre-wrap break-all rounded border border-default bg-elevated/50 p-2 font-mono text-xs">{{ addNode.created.authorize }}</pre>
              <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-copy" @click="copy(addNode.created.authorize)" />
            </div>
            <div>{{ t('nodes.step2') }}</div>
            <div v-if="nodeLog[addNode.created.id]?.length" class="max-h-64 overflow-auto rounded border border-default bg-elevated/50 p-2 font-mono text-xs">
              <div v-for="(l, i) in nodeLog[addNode.created.id]" :key="i">{{ l }}</div>
            </div>
          </div>
        </template>
        <template #footer>
          <div class="flex w-full justify-end gap-2">
            <UButton color="neutral" variant="ghost" :label="t('common.close')" @click="addNode.open = false" />
            <UButton v-if="!addNode.created" :label="t('common.create')" :loading="saving" :disabled="!addNode.model.id || !addNode.model.host" @click="createNode" />
            <UButton v-else icon="i-lucide-download" :label="t('nodes.install')" :loading="nodeBusy === addNode.created.id" @click="installNode(addNode.created)" />
          </div>
        </template>
      </UModal>

      <UModal v-model:open="keyDialog.open" :title="`${t('nodes.key')} – ${keyDialog.id}`" :ui="{ content: 'max-w-2xl' }">
        <template #body>
          <div class="space-y-2 text-sm">
            <div>{{ t('nodes.step1', { user: keyDialog.user }) }}</div>
            <div class="flex items-start gap-2">
              <pre class="flex-1 overflow-x-auto whitespace-pre-wrap break-all rounded border border-default bg-elevated/50 p-2 font-mono text-xs">{{ keyDialog.authorize || '–' }}</pre>
              <UButton v-if="keyDialog.authorize" size="xs" color="neutral" variant="soft" icon="i-lucide-copy" @click="copy(keyDialog.authorize)" />
            </div>
          </div>
        </template>
      </UModal>

      <!-- task / group editor -->
      <UModal v-model:open="editor.open" :title="editor.title" :ui="{ content: 'max-w-3xl' }">
        <template #body>
          <div class="space-y-3">
            <template v-if="editor.kind === 'task'">
              <div class="grid gap-2 sm:grid-cols-3">
                <UFormField :label="t('common.name')"><UInput v-model="editor.model.name" :disabled="!!editor.existing" /></UFormField>
                <UFormField :label="t('cloud.type')"><USelect v-model="editor.model.type" :items="sw.items()" :disabled="!!editor.existing" class="w-full" /></UFormField>
                <UFormField :label="t('cloud.version')">
                  <UInput v-model="editor.model.version" :list="`versions-${editor.model.type}`" :placeholder="taskVersions[0] || ''" autocomplete="off" />
                  <datalist :id="`versions-${editor.model.type}`"><option v-for="v in taskVersions" :key="v" :value="v" /></datalist>
                </UFormField>
                <UFormField :label="t('cloud.memory')" :error="memoryProblem(editor.model.memory) ? t('wizard.memoryInvalid') : undefined"><UInput v-model="editor.model.memory" placeholder="1G" /></UFormField>
                <UFormField :label="t('cloud.min')"><UInput v-model.number="editor.model.minServices" type="number" /></UFormField>
                <UFormField :label="t('cloud.max')"><UInput v-model.number="editor.model.maxServices" type="number" /></UFormField>
                <UFormField :label="t('cloud.node_')"><USelect v-model="editor.model.node" :items="nodeItems" class="w-full" /></UFormField>
              </div>
              <UFormField :label="t('cloud.groups')"><UInput v-model="editor.groupsText" placeholder="lobby" /></UFormField>
              <UFormField :label="t('cloud.templatesOf')"><UInput v-model="editor.templatesText" placeholder="global/paper, lobby/default" class="w-full font-mono" /></UFormField>
              <div class="flex flex-wrap gap-4">
                <USwitch v-model="editor.model.static" :label="t('cloud.static_')" :disabled="!!editor.existing" />
                <USwitch v-model="editor.model.enabled" :label="t('cloud.enabled')" />
                <USwitch v-model="editor.model.autostart" label="autostart" />
                <USwitch v-model="editor.model.maintenance" :label="t('cloud.maintenanceOn')" />
              </div>
              <div class="grid gap-2 rounded border border-default p-2 sm:grid-cols-5">
                <UFormField :label="t('cloud.restartMode')" class="sm:col-span-2"><USelect v-model="editor.model.restart.mode" :items="['always', 'on-crash', 'never'].map(v => ({ label: t(`cloud.restartModes.${v}`), value: v }))" /></UFormField>
                <UFormField :label="t('cloud.delay')"><UInput v-model.number="editor.model.restart.delaySeconds" type="number" /></UFormField>
                <UFormField :label="t('cloud.maxRestarts')"><UInput v-model.number="editor.model.restart.maxRestarts" type="number" /></UFormField>
                <UFormField :label="t('cloud.window')"><UInput v-model.number="editor.model.restart.windowMinutes" type="number" /></UFormField>
                <UFormField :label="t('cloud.inMaintenance')" class="sm:col-span-2"><USelect v-model="editor.model.restart.inMaintenance" :items="['restart', 'stay-down']" /></UFormField>
              </div>
              <div v-if="!editor.model.static" class="grid gap-2 rounded border border-default p-2 sm:grid-cols-4">
                <USwitch v-model="editor.model.autoscale.enabled" :label="t('cloud.autoscale')" class="sm:col-span-4" />
                <UFormField :label="t('cloud.playersPerService')"><UInput v-model.number="editor.model.autoscale.playersPerService" type="number" /></UFormField>
                <UFormField :label="t('cloud.scaleUpAt')"><UInput v-model.number="editor.model.autoscale.scaleUpAt" type="number" step="0.05" /></UFormField>
                <UFormField :label="t('cloud.scaleDown')"><UInput v-model.number="editor.model.autoscale.scaleDownAfterMinutes" type="number" /></UFormField>
              </div>
              <UAlert v-if="!sw.isProxy(editor.model.type) && !sw.info(editor.model.type).proxied" color="info" variant="subtle" icon="i-lucide-info" :description="t('cloud.notProxied', { s: sw.label(editor.model.type) })" />
              <UAlert v-else-if="!sw.isProxy(editor.model.type) && !sw.info(editor.model.type).bridge" color="neutral" variant="subtle" icon="i-lucide-info" :description="t(editor.model.type === 'fabric' ? 'cloud.fabricHint' : 'cloud.noBridge', { s: sw.label(editor.model.type) })" />
              <UCheckbox v-if="!editor.existing && !sw.isProxy(editor.model.type)" v-model="editor.eula" :label="t('cloud.eula')" />
            </template>
            <template v-else>
              <UFormField :label="t('common.name')"><UInput v-model="editor.model.name" :disabled="!!editor.existing" /></UFormField>
              <UFormField :label="t('cloud.templatesOf')"><UInput v-model="editor.templatesText" class="w-full font-mono" /></UFormField>
              <div class="flex gap-4"><USwitch v-model="editor.model.fallback" :label="t('cloud.fallback')" /><USwitch v-model="editor.model.maintenance" :label="t('cloud.maintenanceOn')" /></div>
            </template>
            <UFormField :label="t('cloud.json')" :description="t('cloud.jsonHint')"><UTextarea v-model="editor.json" :rows="6" autoresize class="w-full font-mono text-xs" /></UFormField>
          </div>
        </template>
        <template #footer>
          <div class="flex w-full justify-between gap-2">
            <UButton v-if="editor.existing" color="error" variant="ghost" icon="i-lucide-trash-2" :label="t('common.delete')" @click="deleteEdited" />
            <div class="ml-auto flex gap-2">
              <UButton color="neutral" variant="ghost" :label="t('common.cancel')" @click="editor.open = false" />
              <UButton :label="t('common.save')" :loading="saving" @click="saveEditor" />
            </div>
          </div>
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
const { t } = useT()
const { get, post, put, del, waitJob } = useApi()
const toast = useToast()
const { data, error, refresh } = useLoad<any>('/cloud', 5000)
const tab = ref('services')
const tabs = computed(() => [
  { label: t('cloud.services'), value: 'services', icon: 'i-lucide-boxes' },
  { label: t('cloud.tasks'), value: 'tasks', icon: 'i-lucide-list-checks' },
  { label: t('cloud.groups'), value: 'groups', icon: 'i-lucide-folders' },
  { label: t('cloud.nodes'), value: 'nodes', icon: 'i-lucide-hard-drive' },
  { label: t('cloud.templates'), value: 'templates', icon: 'i-lucide-layers' }
])
const servers = ref<any[]>([])
const templates = ref<any[]>([])
const selected = ref('')
const newRef = ref('')
const newFrom = ref('')
const busy = ref('')
const fbKey = ref(0)
async function loadTemplates () { templates.value = await get('/cloud/templates').catch(() => []) }
onMounted(async () => { servers.value = await get('/servers').catch(() => []); await loadTemplates() })
function stateColor (s: string) { return s === 'running' ? 'success' : s === 'starting' || s === 'prepared' ? 'info' : s === 'crashed' ? 'error' : s === 'stopping' || s === 'unreachable' ? 'warning' : 'neutral' }
async function setMaintenance (v: boolean) { await put('/cloud/maintenance', { enabled: v }).catch(() => {}); await refresh() }
async function svc (s: any, action: string) {
  if (action === 'delete' && !confirm(t('cloud.deleteConfirm', { name: s.id }))) return
  busy.value = s.id
  try { await waitJob(await post(`/cloud/services/${s.id}/${action}`, { warnSeconds: action === 'start' ? undefined : 0 })) } catch {} finally { busy.value = ''; await refresh() }
}
/** A stop waits for the service to end for a while – offer force stop. */
function stuck (s: any) { return (s.stoppingS ?? -1) >= FORCE_STOP_AFTER_S }
const killing = ref('')
async function forceStop (s: any) {
  if (!confirm(t('server.forceStopHint', { name: s.id }))) return
  killing.value = s.id
  try {
    await post(`/servers/${s.id}/kill`)
    // a stop started here finishes on its own (with its own message)
    if (busy.value !== s.id) toast.add({ title: t('common.done'), description: t('server.forceStopped', { name: s.id }), color: 'success', icon: 'i-lucide-check' })
  } catch {} finally { killing.value = ''; await refresh() }
}
async function taskAction (tk: any, action: string) { try { await waitJob(await post(`/cloud/tasks/${tk.name}/${action}`)) } catch {} await refresh() }
async function saveNode (n: any) {
  const b: any = { ramBudgetMb: n.ramBudgetMb, portRange: n.portRange, rconPortRange: n.rconPortRange, maxServices: n.maxServices }
  if (n.remote) { b.address = n.address; b.bindAddress = n.bindAddress || null }
  try { await put(`/cloud/nodes/${n.id}`, b); toast.add({ title: t('common.saved'), color: 'success' }) } catch {}
  await refresh()
}

// ---------------------------------------------------------------- remote nodes
const nodeBusy = ref('')
const nodeLog = reactive<Record<string, string[]>>({})
const addNode = reactive<any>({ open: false, created: null, model: {} })
const keyDialog = reactive<any>({ open: false, id: '', user: '', authorize: '' })
function linkColor (n: any) { const s = n.remote?.installedAt ? n.link?.status : 'notInstalled'; return s === 'online' ? 'success' : s === 'connecting' ? 'info' : s === 'notInstalled' ? 'neutral' : 'error' }
function linkLabel (n: any) { return t(`nodes.status.${n.remote?.installedAt ? n.link?.status || 'offline' : 'notInstalled'}`) }
function openAddNode () {
  Object.assign(addNode, { open: true, created: null, model: { id: '', host: '', sshPort: 22, user: 'root', address: '', ramBudgetMb: 4096, dir: '~/craftdeck-node' } })
}
async function createNode () {
  saving.value = true
  try {
    const m = { ...addNode.model }
    if (!m.address) delete m.address
    addNode.created = await post('/cloud/nodes', m)
    await refresh()
  } catch {} finally { saving.value = false }
}
async function installNode (n: any) {
  nodeBusy.value = n.id
  nodeLog[n.id] = []
  try {
    const job = await post(`/cloud/nodes/${n.id}/install`)
    await waitJob(job, lines => { nodeLog[n.id]!.push(...lines) })
  } catch {} finally { nodeBusy.value = ''; await refresh() }
}
async function reconnectNode (n: any) { try { await post(`/cloud/nodes/${n.id}/reconnect`) } catch {} await refresh() }
async function showKey (n: any) {
  try {
    const d = await get(`/cloud/nodes/${n.id}`)
    Object.assign(keyDialog, { open: true, id: n.id, user: n.remote.user, authorize: d.authorize })
  } catch {}
}
async function removeNode (n: any) {
  if (!confirm(t('nodes.removeConfirm', { id: n.id }))) return
  try {
    const r = await del(`/cloud/nodes/${n.id}`, { uninstall: true })
    if (r?.id) await waitJob(r)
  } catch {}
  await refresh()
}
async function copy (text: string) {
  try { await navigator.clipboard.writeText(text); toast.add({ title: t('nodes.copied'), color: 'success' }) } catch {}
}
async function copyDialog (s: any) {
  const ref = prompt(`${t('cloud.copyToTemplate')} (group/name)`, templates.value[0]?.ref || '')
  if (!ref) return
  try { await waitJob(await post(`/cloud/services/${s.id}/copy-to-template`, { template: ref })); await loadTemplates() } catch {}
}
async function createTemplate () {
  try { await post('/cloud/templates', { template: newRef.value, from: newFrom.value ? { serverId: newFrom.value } : undefined }); selected.value = newRef.value; newRef.value = ''; await loadTemplates() } catch {}
}
async function deleteTemplate () {
  if (!confirm(t('cloud.deleteConfirm', { name: selected.value }))) return
  try { await del(`/cloud/templates/${selected.value}`); selected.value = ''; await loadTemplates() } catch {}
}
const fileInput = ref<HTMLInputElement | null>(null)
let uploadMode = 'file'
function pick (mode: string) { uploadMode = mode; fileInput.value?.click() }
async function upload (e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0]
  if (!f) return
  const path = uploadMode === 'world' ? (prompt('World folder name', 'world') || 'world') : (prompt('Folder inside the template (empty = top)', uploadMode === 'file' && f.name.endsWith('.jar') ? 'plugins' : '') ?? '')
  const q = new URLSearchParams({ mode: uploadMode, path, name: f.name })
  const csrf = (/(?:^|;\s*)craftdeck_csrf=([^;]+)/.exec(document.cookie) || [])[1] || ''
  const res = await fetch(`/api/v1/cloud/templates/${selected.value}/upload?${q}`, { method: 'PUT', body: f, headers: { 'x-craftdeck-csrf': decodeURIComponent(csrf), 'content-type': 'application/octet-stream' } })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) toast.add({ title: t('common.error'), description: body.statusMessage || res.statusText, color: 'error' })
  else toast.add({ title: t('common.saved'), description: body.check?.warnings?.join(' ') || (body.files ? `${body.files} files` : ''), color: 'success' })
  ;(e.target as HTMLInputElement).value = ''
  fbKey.value++
  await loadTemplates()
}

// ---------------------------------------------------------------- task / group editor
const sw = useSoftware()
const taskVersions = ref<string[]>([])
const editor = reactive<any>({ open: false, kind: 'task', existing: null, model: {}, json: '', groupsText: '', templatesText: '', eula: false, title: '' })
// version suggestions for the chosen software (free input stays possible)
watch(() => editor.open && editor.kind === 'task' ? editor.model.type : null, async (type) => {
  taskVersions.value = []
  if (!type) return
  try { taskVersions.value = (await sw.loadVersions(type)).slice(0, 40) } catch {}
  // a new task starts with the newest version of the chosen software (Velocity and Minecraft versions differ)
  if (!editor.existing && editor.model.type === type && taskVersions.value.length && !taskVersions.value.includes(editor.model.version)) editor.model.version = taskVersions.value[0]
})
const saving = ref(false)
// the panel machine and the installed remote nodes
const nodeItems = computed(() => (data.value?.nodes || []).filter((n: any) => !n.remote || n.remote.installedAt).map((n: any) => ({ label: n.remote ? (n.name === n.id ? n.id : `${n.name} (${n.id})`) : `${n.name} (${t('nodes.thisMachine')})`, value: n.id })))
function editTask (tk: any) {
  const m = tk ? JSON.parse(JSON.stringify(tk)) : { name: '', type: 'paper', version: '', memory: '1G', minServices: 1, maxServices: 1, static: false, enabled: true, autostart: false, maintenance: false, groups: [], templates: [], node: 'local' }
  m.node ||= 'local'
  delete m.services
  m.restart ||= {}
  m.autoscale ||= { enabled: false, playersPerService: 20, scaleUpAt: 0.8, scaleDownAfterMinutes: 5 }
  Object.assign(editor, { open: true, kind: 'task', existing: tk, model: m, eula: false, groupsText: m.groups.join(', '), templatesText: m.templates.join(', '), title: tk ? tk.name : t('cloud.newTask') })
  editor.json = JSON.stringify({ properties: m.properties || {}, env: m.env || {}, envFiles: m.envFiles || [], jvmFlags: m.jvmFlags || [], priority: m.priority || {}, deployments: m.deployments || [], staticDir: m.staticDir, staticServiceId: m.staticServiceId, startOrder: m.startOrder ?? 100 }, null, 2)
}
function editGroup (g: any) {
  const m = g ? JSON.parse(JSON.stringify(g)) : { name: '', templates: [], fallback: false, maintenance: false }
  Object.assign(editor, { open: true, kind: 'group', existing: g, model: m, templatesText: (m.templates || []).join(', '), title: g ? g.name : t('cloud.newGroup') })
  editor.json = JSON.stringify({ properties: m.properties || {}, env: m.env || {}, jvmFlags: m.jvmFlags || [], restart: m.restart || {} }, null, 2)
}
const list = (s: string) => s.split(/[\s,]+/).map(x => x.trim()).filter(Boolean)
async function saveEditor () {
  saving.value = true
  try {
    const extra = editor.json.trim() ? JSON.parse(editor.json) : {}
    const m = { ...editor.model, ...extra, templates: list(editor.templatesText) }
    if (editor.kind === 'task') {
      m.groups = list(editor.groupsText)
      m.memory = normalizeMemory(m.memory) || m.memory
      for (const k of Object.keys(m.restart)) if (m.restart[k] === '' || m.restart[k] === undefined) delete m.restart[k]
      if (editor.existing) await put(`/cloud/tasks/${m.name}`, m)
      else await post('/cloud/tasks', { ...m, eula: editor.eula })
    } else if (editor.existing) await put(`/cloud/groups/${m.name}`, m)
    else await post('/cloud/groups', m)
    editor.open = false
    await refresh()
  } catch (e: any) { if (e instanceof SyntaxError) toast.add({ title: t('modules.jsonInvalid'), description: e.message, color: 'error' }) } finally { saving.value = false }
}
async function deleteEdited () {
  if (!confirm(t('cloud.deleteConfirm', { name: editor.model.name }))) return
  try { await del(`/cloud/${editor.kind === 'task' ? 'tasks' : 'groups'}/${editor.model.name}`); editor.open = false; await refresh() } catch {}
}
</script>
