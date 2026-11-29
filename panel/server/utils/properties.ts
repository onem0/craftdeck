// server.properties: read and write while keeping comments and order (line based).
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

export interface PropLine { key?: string; value?: string; raw: string }

function unescape (v: string): string {
  return v.replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : c))
}

function escapeValue (v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/:/g, '\\:').replace(/=/g, '\\=')
}

export function parseProperties (text: string): PropLine[] {
  return text.split(/\r?\n/).map((raw) => {
    const t = raw.trim()
    if (!t || t.startsWith('#') || t.startsWith('!')) return { raw }
    const m = /^([^=:\s]+)\s*[=:]\s*(.*)$/.exec(t)
    if (!m) return { raw }
    return { key: unescape(m[1]!), value: unescape(m[2]!), raw }
  })
}

export function propsToObject (lines: PropLine[]): Record<string, string> {
  const o: Record<string, string> = {}
  for (const l of lines) if (l.key !== undefined) o[l.key] = l.value ?? ''
  return o
}

export function readProperties (dir: string): Record<string, string> {
  const f = join(dir, 'server.properties')
  if (!existsSync(f)) return {}
  return propsToObject(parseProperties(readFileSync(f, 'utf8')))
}

/** Applies changes (null = remove) and returns the new file text. Unknown keys are appended. */
export function updatePropertiesText (text: string, changes: Record<string, string | null>): string {
  const lines = parseProperties(text)
  const done = new Set<string>()
  const out: string[] = []
  for (const l of lines) {
    if (l.key !== undefined && l.key in changes) {
      done.add(l.key)
      const v = changes[l.key]
      if (v === null || v === undefined) continue
      out.push(`${l.key.replace(/:/g, '\\:')}=${escapeValue(v)}`)
    } else out.push(l.raw)
  }
  while (out.length && out[out.length - 1] === '') out.pop()
  for (const [k, v] of Object.entries(changes)) {
    if (!done.has(k) && v !== null && v !== undefined) out.push(`${k}=${escapeValue(v)}`)
  }
  return out.join('\n') + '\n'
}
