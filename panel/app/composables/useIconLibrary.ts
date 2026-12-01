// The proxy's server list icons (GET /proxy/icons), shared by the Proxy page and its icon pickers.
import { fileToIcon, type IconFit } from '~/utils/iconImage'

export interface LibraryIcon { id: string; name: string; bytes: number; created: string; used: boolean; data: string; url: string }

const icons = ref<LibraryIcon[]>([])
const fit = ref<IconFit>('cover')

export function useIconLibrary () {
  const { get, upload } = useApi()
  const toast = useToast()
  const { t } = useT()
  const byId = computed(() => Object.fromEntries(icons.value.map(i => [i.id, i])) as Record<string, LibraryIcon>)

  async function refresh () {
    try {
      const l = await get<Omit<LibraryIcon, 'url'>[]>('/proxy/icons')
      icons.value = l.map(i => ({ ...i, url: `data:image/png;base64,${i.data}` }))
    } catch {}
  }

  /** Scales and uploads image files; returns the ids of the icons that worked (in order). */
  async function add (files: File[] | FileList): Promise<string[]> {
    const ids: string[] = []
    for (const f of Array.from(files)) {
      try {
        const png = await fileToIcon(f, fit.value)
        const r = await upload<{ id: string }>('/proxy/icons', { name: f.name }, png)
        ids.push(r.id)
      } catch (e: any) {
        toast.add({ title: t('proxyPage.iconFailed', { name: f.name }), description: e?.message, color: 'error', icon: 'i-lucide-circle-alert' })
      }
    }
    if (ids.length) await refresh()
    return ids
  }

  return { icons, byId, fit, refresh, add }
}
