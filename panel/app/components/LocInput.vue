<template>
  <UFormField :label="label">
    <div class="flex gap-1">
      <UInput v-for="a in axes" :key="a" :model-value="modelValue?.[a]" type="number" step="0.5" :placeholder="a" class="w-24" @update:model-value="(v: string | number) => set(a, v)" />
    </div>
  </UFormField>
</template>

<script setup lang="ts">
const props = defineProps<{ modelValue: Record<string, number> | undefined; label: string }>()
const emit = defineEmits<{ 'update:modelValue': [v: Record<string, number>] }>()
const axes = computed(() => Object.keys(props.modelValue || { x: 0, y: 0, z: 0 }).filter(k => ['x', 'y', 'z', 'yaw', 'pitch'].includes(k)))
function set (a: string, v: string | number) { emit('update:modelValue', { ...(props.modelValue || {}), [a]: Number(v) }) }
</script>
