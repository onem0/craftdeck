// API helper: adds the CSRF header, shows errors as toasts, follows background jobs.
import type { Ref } from 'vue'

function csrf (): string {
  const m = /(?:^|;\s*)craftdeck_csrf=([^;]+)/.exec(document.cookie)
  return m ? decodeURIComponent(m[1]!) : ''
}

export interface JobInfo { id: string; title: string; state: 'running' | 'done' | 'failed'; log: { ts: string; msg: string }[]; error?: string; result?: unknown; stopSentAt?: string }

export function useApi () {
  const toast = useToast()
  const { t } = useT()

  async function request<T = any> (path: string, opts: { method?: string; body?: any; query?: Record<string, any>; silent?: boolean } = {}): Promise<T> {
    try {
      return await $fetch<T>(`/api/v1${path}`, {
        method: (opts.method || 'GET') as any,
        body: opts.body,
        query: opts.query,
        headers: { 'x-craftdeck-csrf': csrf() }
      })
    } catch (e: any) {
      const status = e?.response?.status
      if (status === 401 && !path.startsWith('/auth')) {
        navigateTo('/login')
        throw e
      }
      if (!opts.silent) toast.add({ title: t('common.error'), description: e?.data?.statusMessage || e?.data?.message || e?.message, color: 'error', icon: 'i-lucide-circle-alert' })
      throw e
    }
  }

  const get = <T = any>(path: string, query?: Record<string, any>) => request<T>(path, { query })
  const post = <T = any>(path: string, body?: any) => request<T>(path, { method: 'POST', body })
  const put = <T = any>(path: string, body?: any) => request<T>(path, { method: 'PUT', body })
  const del = <T = any>(path: string, body?: any) => request<T>(path, { method: 'DELETE', body })

  /** Uploads a file as raw body (PUT) with progress; errors are thrown, not shown. */
  function upload<T = any> (path: string, query: Record<string, string>, file: Blob, onProgress?: (loaded: number) => void): Promise<T> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('PUT', `/api/v1${path}?${new URLSearchParams(query)}`)
      xhr.setRequestHeader('x-craftdeck-csrf', csrf())
      xhr.setRequestHeader('content-type', 'application/octet-stream')
      xhr.upload.onprogress = (e) => onProgress?.(e.loaded)
      xhr.onload = () => {
        let b: any = {}
        try { b = JSON.parse(xhr.responseText) } catch {}
        if (xhr.status >= 200 && xhr.status < 300) return resolve(b as T)
        if (xhr.status === 401) navigateTo('/login')
        reject(new Error(b.statusMessage || b.message || xhr.statusText || `HTTP ${xhr.status}`))
      }
      xhr.onerror = () => reject(new Error('Network error'))
      xhr.send(file)
    })
  }

  /** Waits for a background job; calls onLog with new lines and onUpdate with every state of the job. */
  async function waitJob (job: JobInfo, onLog?: (lines: string[]) => void, onUpdate?: (job: JobInfo) => void): Promise<JobInfo> {
    let seen = 0
    let j = job
    while (true) {
      j = await get<JobInfo>(`/jobs/${job.id}`)
      if (onLog && j.log.length > seen) { onLog(j.log.slice(seen).map(l => l.msg)); seen = j.log.length }
      onUpdate?.(j)
      if (j.state !== 'running') break
      await new Promise(r => setTimeout(r, 1000))
    }
    if (j.state === 'failed') toast.add({ title: j.title, description: j.error, color: 'error', icon: 'i-lucide-circle-alert' })
    else toast.add({ title: t('common.done'), description: j.log.at(-1)?.msg || j.title, color: 'success', icon: 'i-lucide-check' })
    return j
  }

  return { request, get, post, put, del, upload, waitJob }
}

/** Loads data and optionally refreshes it every `poll` ms while the component is mounted. */
export function useLoad<T> (path: string | (() => string), poll = 0): { data: Ref<T | null>; error: Ref<string | null>; loading: Ref<boolean>; refresh: () => Promise<void> } {
  const { request } = useApi()
  const data = ref<T | null>(null) as Ref<T | null>
  const error = ref<string | null>(null)
  const loading = ref(false)
  let timer: ReturnType<typeof setInterval> | null = null
  async function refresh () {
    loading.value = true
    try {
      data.value = await request<T>(typeof path === 'function' ? path() : path, { silent: true })
      error.value = null
    } catch (e: any) {
      error.value = e?.data?.statusMessage || e?.message || 'error'
    } finally {
      loading.value = false
    }
  }
  onMounted(() => {
    refresh()
    if (poll) timer = setInterval(() => { if (!document.hidden) refresh() }, poll)
  })
  onBeforeUnmount(() => { if (timer) clearInterval(timer) })
  return { data, error, loading, refresh }
}
