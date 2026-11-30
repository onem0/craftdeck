// The module permissions of an MCP token as a checklist – the same list as on the Modules page – and back.
//   module.read      targets = module ids
//   module.action    targets = "module/action" or a module id (all of its actions); limits.services, limits.params
//   module.settings  limits.keys = "module/key" or "module/*" (all of its settings); limits.scopes
// Entries the list cannot show (patterns set through the API/CLI) are kept as they are and shown separately.
// An empty list means "all" on the server – so "nothing ticked" must never be saved (moduleAccessProblem).

export type ModulePerm = 'module.read' | 'module.action' | 'module.settings'
export const MODULE_PERMS: ModulePerm[] = ['module.read', 'module.action', 'module.settings']

export interface ModuleAccess {
  all: boolean // every module / action / setting, also of modules that register later
  picked: string[] // read: "mod"; action: "mod/action" | "mod/*"; settings: "mod/key" | "mod/*"
  whereAll: boolean // settings: every scope; action: every service
  where: string[] // settings: "network" | "group" | "group:x" | "task" | "task:x" | "service" | "service:x"; action: service ids
  extra: string[] // rules from the API/CLI the list cannot show (kept)
  extraWhere: string[]
  keep: Record<string, unknown> // other limits kept as they are (action params)
}

const ID = /^[a-z0-9][a-z0-9_-]{0,47}$/
const KEY = /^[\w.-]{1,100}$/ // no "*", "?", "=" or "/"
const GLOB = /[*?]/

function glob (pattern: string, value: string): boolean {
  const re = '^' + pattern.split('').map(ch => (ch === '*' ? '.*' : ch === '?' ? '.' : ch.replace(/[.+^${}()|[\]\\]/g, '\\$&'))).join('') + '$'
  return new RegExp(re, 'is').test(value)
}

interface Grant { targets?: string[]; limits?: Record<string, any> }

export function moduleAccessFromGrant (kind: ModulePerm, grant?: Grant): ModuleAccess {
  const g = grant || {}
  const st: ModuleAccess = { all: true, picked: [], whereAll: true, where: [], extra: [], extraWhere: [], keep: {} }
  if (kind !== 'module.settings') {
    const t = g.targets || []
    if (t.length) st.all = false
    for (const x of t) {
      if (kind === 'module.read') { (ID.test(x) ? st.picked : st.extra).push(x); continue }
      const [m, a, ...rest] = x.split('/')
      if (ID.test(x)) st.picked.push(`${x}/*`)
      else if (!rest.length && a !== undefined && ID.test(m!) && (a === '*' || ID.test(a))) st.picked.push(x)
      else st.extra.push(x)
    }
    if (kind === 'module.action') {
      const sv = g.limits?.services as string[] | undefined
      if (sv?.length) { st.whereAll = false; for (const s of sv) (GLOB.test(s) ? st.extraWhere : st.where).push(s) }
      if (g.limits?.params) st.keep.params = g.limits.params
    }
    return st
  }
  // settings: targets AND keys are written as keys "module/key" (the same meaning)
  const targets = g.targets || []
  let keys = (g.limits?.keys as string[] | undefined) || []
  st.all = !targets.length && !keys.length
  if (targets.length) {
    keys = !keys.length
      ? targets.map(t => `${t}/*`)
      : keys.flatMap((k) => {
        const slash = k.indexOf('/'), eq = k.indexOf('=')
        if (!(slash >= 0 && (eq < 0 || slash < eq))) return targets.map(t => `${t}/${k}`)
        const m = k.slice(0, slash)
        return !GLOB.test(m) && targets.some(t => glob(t, m)) ? [k] : [] // only what the targets allowed anyway
      })
  }
  for (const k of keys) {
    const i = k.indexOf('/')
    const m = k.slice(0, i), key = k.slice(i + 1)
    if (i > 0 && ID.test(m) && (key === '*' || KEY.test(key))) st.picked.push(k)
    else st.extra.push(k)
  }
  const sc = g.limits?.scopes as string[] | undefined
  if (sc?.length) { st.whereAll = false; for (const s of sc) (GLOB.test(s) ? st.extraWhere : st.where).push(s) }
  return st
}

export function grantFromModuleAccess (kind: ModulePerm, st: ModuleAccess): Grant {
  if (kind === 'module.read') return st.all ? {} : { targets: [...st.picked, ...st.extra] }
  const g: Grant = {}
  const limits: Record<string, unknown> = {}
  if (kind === 'module.action') {
    Object.assign(limits, st.keep)
    if (!st.all) g.targets = [...st.picked.map(p => (p.endsWith('/*') ? p.slice(0, -2) : p)), ...st.extra]
    if (!st.whereAll) limits.services = [...st.where, ...st.extraWhere]
  } else {
    if (!st.all) limits.keys = [...st.picked, ...st.extra]
    if (!st.whereAll) limits.scopes = [...st.where, ...st.extraWhere]
  }
  if (Object.keys(limits).length) g.limits = limits
  return g
}

/** Why the list cannot be saved like this (nothing ticked would mean "all" on the server), or null. */
export function moduleAccessProblem (st: ModuleAccess): 'nothing' | 'where' | null {
  if (!st.all && !st.picked.length && !st.extra.length) return 'nothing'
  if (!st.whereAll && !st.where.length && !st.extraWhere.length) return 'where'
  return null
}
