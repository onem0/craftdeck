<template>
  <div class="grid gap-4 lg:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]">
    <UCard :ui="{ body: 'p-2 sm:p-2' }">
      <div class="max-h-[65vh] overflow-auto">
        <button v-for="l in list || []" :key="l.name" class="flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left text-sm hover:bg-elevated" :class="name === l.name ? 'bg-elevated' : ''" @click="open(l.name)">
          <span class="truncate">{{ l.name }}</span><span class="text-xs text-muted">{{ fmtBytes(l.size) }}</span>
        </button>
      </div>
    </UCard>
    <UCard v-if="text !== null">
      <template #header>
        <div class="flex items-center gap-2"><code class="text-sm">{{ name }}</code><UInput v-model="filter" size="sm" icon="i-lucide-filter" class="ml-auto w-48" /></div>
      </template>
      <pre class="max-h-[65vh] overflow-auto text-xs whitespace-pre-wrap break-all">{{ filtered }}</pre>
    </UCard>
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{ id: string }>()
const { fmtBytes } = useT()
const { request } = useApi()
const { data: list } = useLoad<any[]>(() => `/servers/${props.id}/logs`)
const name = ref('')
const text = ref<string | null>(null)
const filter = ref('')
const filtered = computed(() => !filter.value ? text.value : (text.value || '').split('\n').filter(l => l.toLowerCase().includes(filter.value.toLowerCase())).join('\n'))
async function open (n: string) {
  name.value = n
  text.value = await request<string>(`/servers/${props.id}/logs/${encodeURIComponent(n)}`, { query: { tail: 5000 } })
}
</script>
