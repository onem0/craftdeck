// JVM settings live in the server's start.sh (the panel parses and rewrites its "exec java ..." line).
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export interface JvmSettings { xms: string | null; xmx: string | null; flags: string[]; jar: string; args: string[]; line: string }

function tokenize (line: string): string[] {
  const out: string[] = []
  let cur = ''
  let q: string | null = null
  for (const ch of line) {
    if (q) { if (ch === q) q = null; else cur += ch; continue }
    if (ch === '"' || ch === "'") { q = ch; continue }
    if (/\s/.test(ch)) { if (cur) { out.push(cur); cur = '' } continue }
    cur += ch
  }
  if (cur) out.push(cur)
  return out
}

function findJavaLine (text: string): number {
  const lines = text.split('\n')
  return lines.findIndex(l => /^\s*(exec\s+)?java(\s|$)/.test(l))
}

export function readJvm (dir: string): JvmSettings | null {
  const f = join(dir, 'start.sh')
  if (!existsSync(f)) return null
  const text = readFileSync(f, 'utf8')
  const i = findJavaLine(text)
  if (i < 0) return null
  const line = text.split('\n')[i]!
  const t = tokenize(line.replace(/^\s*exec\s+/, '')).slice(1) // drop "java"
  let xms: string | null = null
  let xmx: string | null = null
  const flags: string[] = []
  let jar = 'server.jar'
  const args: string[] = []
  // like the java launcher: "-jar" is a mode flag, the jar is the first non-option argument
  // (so "java -jar -Xmx10G paper.jar" is valid and -Xmx10G is still a JVM option)
  for (let k = 0; k < t.length; k++) {
    const a = t[k]!
    if (a === '-jar') continue
    if (!a.startsWith('-')) { jar = a; args.push(...t.slice(k + 1)); break }
    if (a.startsWith('-Xms')) xms = a.slice(4)
    else if (a.startsWith('-Xmx')) xmx = a.slice(4)
    else flags.push(a)
  }
  return { xms, xmx, flags, jar, args, line }
}

const SIZE = /^\d+[KMGkmg]$/
const SAFE_TOKEN = /^[A-Za-z0-9_\-+:=.,/@%]+$/

export function buildJavaLine (j: { xms: string | null; xmx: string | null; flags: string[]; jar: string; args: string[] }): string {
  if (j.xms && !SIZE.test(j.xms)) throw createError({ statusCode: 400, statusMessage: 'Invalid -Xms' })
  if (j.xmx && !SIZE.test(j.xmx)) throw createError({ statusCode: 400, statusMessage: 'Invalid -Xmx' })
  for (const t of [...j.flags, j.jar, ...j.args]) {
    if (!SAFE_TOKEN.test(t)) throw createError({ statusCode: 400, statusMessage: `Invalid token: ${t}` })
  }
  const parts = ['exec java']
  if (j.xms) parts.push(`-Xms${j.xms}`)
  if (j.xmx) parts.push(`-Xmx${j.xmx}`)
  parts.push(...j.flags, '-jar', j.jar, ...j.args)
  return parts.join(' ')
}

export function writeJvm (s: ServerEntry, j: { xms: string | null; xmx: string | null; flags: string[]; jar?: string; args?: string[] }): JvmSettings {
  const f = join(s.dir, 'start.sh')
  const cur = readJvm(s.dir)
  if (!cur) throw createError({ statusCode: 409, statusMessage: 'start.sh with a java line not found' })
  const text = readFileSync(f, 'utf8')
  const lines = text.split('\n')
  const i = findJavaLine(text)
  lines[i] = buildJavaLine({ xms: j.xms, xmx: j.xmx, flags: j.flags, jar: j.jar || cur.jar, args: j.args || cur.args })
  writeServerFile(s, f, lines.join('\n'), 0o755)
  return readJvm(s.dir)!
}
