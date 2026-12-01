<template>
  <div class="flex items-center gap-3 rounded bg-[#1d1d1d] p-3 font-mono text-sm text-[#aaaaaa]">
    <img v-if="icon" :src="icon" alt="" class="shrink-0 [image-rendering:pixelated]" :class="large ? 'size-16' : 'size-12'">
    <div v-else class="shrink-0 rounded bg-[#3a3a3a]" :class="large ? 'size-16' : 'size-12'" />
    <div class="min-w-0 flex-1">
      <div class="flex justify-between gap-2"><span class="text-white">Minecraft Server</span><span v-if="version" class="shrink-0" v-html="miniMessageToHtml(version, values)" /><span v-else class="shrink-0">{{ values.online }}/{{ values.max }}</span></div>
      <div class="truncate" v-html="miniMessageToHtml(line1 || '', values)" />
      <div class="truncate" v-html="miniMessageToHtml(line2 || '', values)" />
    </div>
  </div>
</template>

<script setup lang="ts">
defineProps<{ line1?: string; line2?: string; version?: string; icon?: string; large?: boolean; values: Record<string, string> }>()
</script>
