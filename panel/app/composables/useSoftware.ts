// Server software craftdeck can run (GET /software, loaded once) and the versions per software (cached).
export interface SoftwareEntry {
  id: string
  label: string
  kind: 'server' | 'proxy'
  proxied: boolean // services sit behind the proxy (Velocity forwarding); vanilla: never
  bridge: boolean
  luckperms: boolean
  addons: { dir: 'plugins' | 'mods'; projectType: 'plugin' | 'mod' } | null
  source: string
  builds: boolean
}

const FALLBACK: SoftwareEntry[] = [
  { id: 'paper', label: 'Paper', kind: 'server', proxied: true, bridge: true, luckperms: true, addons: { dir: 'plugins', projectType: 'plugin' }, source: '', builds: true },
  { id: 'velocity', label: 'Velocity', kind: 'proxy', proxied: false, bridge: true, luckperms: true, addons: { dir: 'plugins', projectType: 'plugin' }, source: '', builds: true }
]

export function useSoftware () {
  const list = useState<SoftwareEntry[]>('software', () => [])
  const versions = useState<Record<string, string[]>>('software-versions', () => ({}))
  const { request } = useApi()

  async function load () {
    if (list.value.length) return list.value
    try { list.value = await request<SoftwareEntry[]>('/software', { silent: true }) } catch { list.value = FALLBACK }
    return list.value
  }

  /** Versions of a software, newest first – throws (without a toast) when its download API is not reachable. */
  async function loadVersions (type: string): Promise<string[]> {
    if (versions.value[type]) return versions.value[type]
    const r = await request<{ versions: string[] }>(`/software/${encodeURIComponent(type)}/versions`, { silent: true })
    versions.value = { ...versions.value, [type]: r.versions }
    return r.versions
  }

  const all = computed(() => list.value.length ? list.value : FALLBACK)
  const info = (type: string | undefined) => all.value.find(s => s.id === type) || all.value[0]!
  const label = (type: string | undefined) => all.value.find(s => s.id === type)?.label || type || ''
  const isProxy = (type: string | undefined) => info(type).kind === 'proxy'
  /** Paper and its forks: TPS/MSPT commands. */
  const paperFamily = (type: string | undefined) => ['paper', 'purpur', 'folia'].includes(String(type))
  const items = (kind?: 'server' | 'proxy') => all.value.filter(s => !kind || s.kind === kind).map(s => ({ label: s.label, value: s.id }))

  load()
  return { list: all, load, loadVersions, versions, info, label, isProxy, paperFamily, items }
}
