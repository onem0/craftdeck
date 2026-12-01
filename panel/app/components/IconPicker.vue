<template>
  <UPopover v-model:open="open" :content="{ align: 'start' }">
    <slot>
      <UButton color="neutral" variant="outline" size="sm" class="max-w-full gap-2">
        <img v-if="current" :src="current.url" alt="" class="size-6 shrink-0 rounded-sm [image-rendering:pixelated]">
        <UIcon v-else :name="modelValue ? 'i-lucide-image-off' : 'i-lucide-image'" class="size-5 shrink-0" />
        <span class="truncate">{{ current ? current.name : modelValue ? t('proxyPage.missingIcon') : (noneLabel || t('proxyPage.chooseIcon')) }}</span>
      </UButton>
    </slot>
    <template #content>
      <div class="w-80 space-y-2 p-3" @dragover.prevent @drop.prevent="(e: DragEvent) => e.dataTransfer && upload(e.dataTransfer.files)">
        <div class="flex items-center gap-2">
          <UButton size="xs" icon="i-lucide-upload" :label="t('proxyPage.uploadIcons')" :loading="busy" @click="input?.click()" />
          <USelect v-model="fit" size="xs" :items="[{ label: t('proxyPage.fitCover'), value: 'cover' }, { label: t('proxyPage.fitContain'), value: 'contain' }]" class="w-36" />
          <input ref="input" type="file" accept="image/*" multiple class="hidden" @change="onFile">
        </div>
        <div class="grid max-h-64 grid-cols-6 gap-1.5 overflow-auto">
          <button v-if="noneLabel" type="button" :title="noneLabel" class="flex size-11 items-center justify-center rounded border" :class="!modelValue ? 'border-primary ring-2 ring-primary' : 'border-default hover:border-primary'" @click="choose('')">
            <UIcon name="i-lucide-ban" class="size-5 text-muted" />
          </button>
          <button v-for="i in icons" :key="i.id" type="button" :title="i.name" class="rounded border p-0.5" :class="i.id === modelValue ? 'border-primary ring-2 ring-primary' : 'border-default hover:border-primary'" @click="choose(i.id)">
            <img :src="i.url" :alt="i.name" class="size-10 [image-rendering:pixelated]">
          </button>
        </div>
        <div v-if="!icons.length" class="text-xs text-muted">{{ t('proxyPage.noIcons') }}</div>
        <div class="text-xs text-muted">{{ t('proxyPage.iconHint') }}</div>
      </div>
    </template>
  </UPopover>
</template>

<script setup lang="ts">
// Chooses a server list icon from the uploaded ones, or uploads new ones (scaled to 64×64 in the browser).
// mode "select": v-model is the chosen id ('' = none). mode "add": emits add(ids) for every icon clicked or uploaded.
const props = withDefaults(defineProps<{ modelValue?: string; noneLabel?: string; mode?: 'select' | 'add' }>(), { modelValue: '', noneLabel: '', mode: 'select' })
const emit = defineEmits<{ 'update:modelValue': [id: string]; add: [ids: string[]] }>()
const { t } = useT()
const { icons, byId, fit, add } = useIconLibrary()
const open = ref(false)
const busy = ref(false)
const input = ref<HTMLInputElement | null>(null)
const current = computed(() => (props.modelValue ? byId.value[props.modelValue] : undefined))

function choose (id: string) {
  if (props.mode === 'add') { if (id) emit('add', [id]) } else emit('update:modelValue', id)
  open.value = false
}
async function upload (files: FileList | File[]) {
  if (!files.length) return
  busy.value = true
  try {
    const ids = await add(files)
    if (!ids.length) return
    if (props.mode === 'add') emit('add', ids)
    else emit('update:modelValue', ids[0]!)
    open.value = false
  } finally { busy.value = false }
}
function onFile (e: Event) {
  const el = e.target as HTMLInputElement
  if (el.files) upload(Array.from(el.files))
  el.value = ''
}
</script>
