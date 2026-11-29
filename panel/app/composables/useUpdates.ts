// Shared update state for the banner (layout) and the updates page: polls /updates, runs "update & restart" and
// follows the panel restart until the new version answers (or the updater went back to the old one).
const status = ref<any>(null)
const phase = ref<'idle' | 'running' | 'restarting' | 'done' | 'failed'>('idle')
const log = ref<string[]>([])
const message = ref('')
let timer: ReturnType<typeof setInterval> | null = null
let users = 0

export function useUpdates () {
  const { get, post, request } = useApi()
  const toast = useToast()
  const { t } = useT()

  async function refresh () {
    try { status.value = await request('/updates', { silent: true }) } catch {}
  }

  async function check () {
    status.value = await post('/updates/check')
  }

  /** Waits until the panel answers as `to` (true) – or as `from` again with a failed result (false). */
  async function waitForPanel (to: string, from: string): Promise<boolean> {
    for (let i = 0; i < 120; i++) {
      await new Promise(r => setTimeout(r, 2000))
      try {
        const v = await request<any>('/system/version', { silent: true })
        if (v.id === to && v.startupOk) return true
        if (v.id === from && i > 4) {
          const s = await request<any>('/updates', { silent: true })
          if (s.lastResult && s.lastResult.to === to && !s.lastResult.ok) { message.value = s.lastResult.error || ''; return false }
        }
      } catch {}
    }
    message.value = t('selfUpdate.noAnswer')
    return false
  }

  async function follow (job: any, label: string) {
    phase.value = 'running'
    log.value = []
    message.value = ''
    let seen = 0
    let j = job
    while (true) {
      j = await get(`/jobs/${job.id}`)
      if (j.log.length > seen) { log.value.push(...j.log.slice(seen).map((l: any) => l.msg)); seen = j.log.length }
      if (j.state !== 'running') break
      await new Promise(r => setTimeout(r, 1000))
    }
    if (j.state === 'failed') {
      phase.value = 'failed'
      message.value = j.error
      toast.add({ title: label, description: j.error, color: 'error', icon: 'i-lucide-circle-alert' })
      await refresh()
      return
    }
    const r = j.result || {}
    if (!r.restarting) { phase.value = 'done'; message.value = log.value.at(-1) || ''; await refresh(); return }
    phase.value = 'restarting'
    const ok = await waitForPanel(r.to, r.from)
    phase.value = ok ? 'done' : 'failed'
    if (ok) {
      toast.add({ title: t('selfUpdate.nowRunning', { v: r.to }), color: 'success', icon: 'i-lucide-check' })
      setTimeout(() => location.reload(), 1200)
    } else {
      toast.add({ title: t('selfUpdate.failedBack', { v: r.from }), description: message.value, color: 'error', icon: 'i-lucide-undo-2' })
      await refresh()
    }
  }

  async function apply (version?: string) {
    const job = await post('/updates/apply', version ? { version } : {})
    await follow(job, t('selfUpdate.apply'))
  }

  async function rollback (version?: string) {
    const job = await post('/updates/rollback', version ? { version } : {})
    await follow(job, t('selfUpdate.rollback'))
  }

  async function skip (version?: string) {
    await post('/updates/skip', version ? { version } : {})
    await refresh()
  }

  onMounted(() => {
    users++
    if (!timer) { refresh(); timer = setInterval(() => { if (!document.hidden && phase.value !== 'restarting') refresh() }, 60000) }
  })
  onBeforeUnmount(() => {
    users--
    if (!users && timer) { clearInterval(timer); timer = null }
  })

  return { status, phase, log, message, refresh, check, apply, rollback, skip }
}
