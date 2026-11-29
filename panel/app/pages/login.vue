<template>
  <div class="min-h-dvh w-full flex items-center justify-center p-4">
    <UCard class="w-full max-w-sm">
      <template #header>
        <div class="flex items-center gap-2 font-semibold"><img src="/favicon.svg" class="size-6" alt="">craftdeck</div>
      </template>
      <form class="space-y-4" @submit.prevent="login">
        <UFormField :label="t('login.password')">
          <UInput v-model="password" type="password" autocomplete="current-password" class="w-full" autofocus />
        </UFormField>
        <UButton type="submit" :loading="busy" block :label="t('login.submit')" />
      </form>
    </UCard>
  </div>
</template>

<script setup lang="ts">
definePageMeta({ layout: false })
const { t } = useT()
const { post } = useApi()
const password = ref('')
const busy = ref(false)
async function login () {
  busy.value = true
  try {
    await post('/auth/login', { password: password.value })
    await navigateTo('/')
  } catch {} finally { busy.value = false }
}
</script>
