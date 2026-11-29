<template>
  <UCard :ui="{ body: 'p-0 sm:p-0' }">
    <div ref="box" class="h-[60vh] overflow-auto bg-black/90 p-3 font-mono text-xs leading-5 text-zinc-200" @scroll="onScroll">
      <div v-for="(l, i) in lines" :key="i" :class="lineClass(l)" class="whitespace-pre-wrap break-all">{{ l }}</div>
    </div>
    <form class="flex gap-2 border-t border-default p-2" @submit.prevent="send">
      <UInput v-model="cmd" :placeholder="t('console.placeholder')" class="flex-1 font-mono" autocomplete="off" @keydown.up.prevent="hist(-1)" @keydown.down.prevent="hist(1)" />
      <UButton type="submit" icon="i-lucide-send" :label="t('console.send')" :loading="busy" />
      <UButton color="neutral" variant="ghost" :icon="follow ? 'i-lucide-arrow-down-to-line' : 'i-lucide-pause'" :aria-label="t('console.follow')" @click="follow = !follow" />
      <UButton color="neutral" variant="ghost" icon="i-lucide-eraser" :aria-label="t('console.clear')" @click="lines = []" />
    </form>
    <div class="px-3 pb-2 text-xs text-muted">{{ t('console.viaConsole') }}</div>
  </UCard>
</template>

<script setup lang="ts">
const props = defineProps<{ id: string; type: string }>()
const { t } = useT()
const { post } = useApi()
const lines = ref<string[]>([])
const cmd = ref('')
const busy = ref(false)
const follow = ref(true)
const box = ref<HTMLElement | null>(null)
const history: string[] = []
let hIdx = 0
let es: EventSource | null = null
let partial = ''
// strip ANSI escape sequences
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g
function push (text: string) {
  const parts = (partial + text.replace(ANSI, '')).split('\n')
  partial = parts.pop() || ''
  lines.value.push(...parts)
  if (lines.value.length > 3000) lines.value.splice(0, lines.value.length - 3000)
  if (follow.value) nextTick(() => { if (box.value) box.value.scrollTop = box.value.scrollHeight })
}
function onScroll () {
  const b = box.value
  if (b) follow.value = b.scrollHeight - b.scrollTop - b.clientHeight < 40
}
function lineClass (l: string) {
  if (/\b(ERROR|SEVERE|Exception)\b/.test(l)) return 'text-red-400'
  if (/\bWARN(ING)?\b/.test(l)) return 'text-amber-300'
  return ''
}
onMounted(() => {
  es = new EventSource(`/api/v1/servers/${props.id}/console/stream`)
  es.addEventListener('log', (e: MessageEvent) => push(JSON.parse(e.data)))
  es.addEventListener('rotate', () => push('\n——— log rotated / server restarted ———\n'))
})
onBeforeUnmount(() => es?.close())
function hist (d: number) {
  if (!history.length) return
  hIdx = Math.max(0, Math.min(history.length, hIdx + d))
  cmd.value = history[hIdx] || ''
}
async function send () {
  const c = cmd.value.trim()
  if (!c) return
  busy.value = true
  try {
    await post(`/servers/${props.id}/command`, { command: c, console: true })
    history.push(c)
    hIdx = history.length
    cmd.value = ''
  } catch {} finally { busy.value = false }
}
</script>
