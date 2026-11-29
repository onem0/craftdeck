// Minimal i18n. craftdeck ships English; more languages can be added to locales/messages.ts (stored per browser).
import { messages, type Lang } from '~/locales/messages'

const lang = ref<Lang>('en')
let initialised = false

function lookup (l: Lang, key: string): string | undefined {
  return key.split('.').reduce<any>((o, k) => (o && typeof o === 'object' ? o[k] : undefined), messages[l])
}

export function useT () {
  if (!initialised && import.meta.client) {
    initialised = true
    const stored = localStorage.getItem('craftdeck-lang') as Lang | null
    if (stored && stored in messages) lang.value = stored
  }
  function t (key: string, params?: Record<string, string | number>): string {
    let s = lookup(lang.value, key) ?? lookup('en', key) ?? key
    if (params) for (const [k, v] of Object.entries(params)) s = s.replaceAll(`{${k}}`, String(v))
    return s
  }
  function setLang (l: Lang) {
    lang.value = l
    localStorage.setItem('craftdeck-lang', l)
    document.documentElement.lang = l
  }
  function initFromServer (l: Lang) {
    if (!localStorage.getItem('craftdeck-lang')) lang.value = l
    document.documentElement.lang = lang.value
  }
  const locale = computed(() => (lang.value === 'en' ? 'en-GB' : lang.value))
  function fmtDate (iso: string | null | undefined, withTime = true): string {
    if (!iso) return '–'
    const d = new Date(iso)
    return withTime ? d.toLocaleString(locale.value, { dateStyle: 'medium', timeStyle: 'short' }) : d.toLocaleDateString(locale.value)
  }
  function fmtBytes (n: number | null | undefined): string {
    if (n === null || n === undefined) return '…'
    if (n >= 1e9) return (n / 1e9).toFixed(1) + ' GB'
    if (n >= 1e6) return (n / 1e6).toFixed(0) + ' MB'
    return (n / 1e3).toFixed(0) + ' kB'
  }
  function fmtDuration (s: number | null | undefined): string {
    if (!s && s !== 0) return '–'
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60)
    return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`
  }
  return { t, lang, setLang, initFromServer, locale, fmtDate, fmtBytes, fmtDuration }
}
