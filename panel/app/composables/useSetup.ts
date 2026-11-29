// Shared first-run state (dashboard hint, "no proxy" banner, setup dialog).
const setup = ref<any>(null)
const dialogOpen = ref(false)
let timer: ReturnType<typeof setInterval> | null = null

export function useSetup () {
  const { request } = useApi()
  async function refresh () {
    try { setup.value = await request('/setup', { silent: true }) } catch {}
  }
  onMounted(() => {
    if (!timer) { refresh(); timer = setInterval(() => { if (!document.hidden) refresh() }, 15000) }
  })
  return { setup, dialogOpen, refresh, open: () => { dialogOpen.value = true } }
}
