// Tiny router for /api/v1. All routes are declared in one table (server/api-routes/*), which also
// generates the API reference (GET /api/v1/routes, docs/api.md).
import type { H3Event } from 'h3'

export type Params = Record<string, string>
export type Handler = (event: H3Event, params: Params) => unknown | Promise<unknown>
export interface RouteDef { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; path: string; summary: string; handler: Handler; regex: RegExp; keys: string[]; audit?: string }

export const routeTable: RouteDef[] = []

export function route (method: RouteDef['method'], path: string, summary: string, handler: Handler, opts: { audit?: string } = {}): void {
  const keys: string[] = []
  const regex = new RegExp('^' + path.replace(/:([a-zA-Z]+)/g, (_, k) => { keys.push(k); return '([^/]+)' }) + '/?$')
  routeTable.push({ method, path, summary, handler, regex, keys, audit: opts.audit })
}

export function matchRoute (method: string, path: string): { def: RouteDef; params: Params } | null {
  for (const def of routeTable) {
    if (def.method !== method) continue
    const m = def.regex.exec(path)
    if (!m) continue
    const params: Params = {}
    def.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]!) })
    return { def, params }
  }
  return null
}

/** Reads the JSON body (object). */
export async function body<T = Record<string, any>> (event: H3Event): Promise<T> {
  const b = await readBody(event).catch(() => ({}))
  return (b && typeof b === 'object' ? b : {}) as T
}

export function str (v: unknown, name: string, max = 500): string {
  if (typeof v !== 'string' || !v.length) throw createError({ statusCode: 400, statusMessage: `${name} required` })
  return oneLine(v, max)
}
