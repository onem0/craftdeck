<template>
  <div class="flex items-center gap-3 rounded bg-[#1d1d1d] p-3 font-mono text-sm text-[#aaaaaa]">
    <div class="size-10 shrink-0 rounded bg-[#3a3a3a]" />
    <div class="min-w-0 flex-1">
      <div class="flex justify-between gap-2"><span class="text-white">Minecraft Server</span><span v-if="version" v-html="miniMessageToHtml(version, values)" /><span v-else>{{ values.online }}/{{ values.max }}</span></div>
      <div v-html="miniMessageToHtml(line1 || '', values)" />
      <div v-html="miniMessageToHtml(line2 || '', values)" />
    </div>
  </div>
</template>

<script setup lang="ts">
defineProps<{ line1?: string; line2?: string; version?: string; values: Record<string, string> }>()
</script>
