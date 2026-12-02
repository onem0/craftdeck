// What a backup takes from a folder: include entries (relative paths, globs, shortcuts) become a short list of
// concrete paths, exclude globs leave things out. The same selection becomes restic arguments (paths + --exclude
// anchored at the folder) or the file list of a tar archive. Globs: * (no /), ** (anything), ? – relative to the
// folder, like the deployments of tasks.
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Left out of server folders unless a plan removes them from its excludes. */
export const SERVER_DEFAULT_EXCLUDES = ['logs/**', 'cache/**', 'libraries/**', 'versions/**', 'crash-reports/**', 'debug/**', '.craftdeck/**', '.craftdeck-tmp/**',
  '**/session.lock', 'plugins/.paper-remapped/**', 'plugins/spark/tmp/**', '.fabric/**']

/** Never part of a backup: restore staging folders of craftdeck itself. */
const ALWAYS_EXCLUDED = ['.craftdeck-restore-*/**']

export const INCLUDE_SHORTCUTS = ['@worlds', '@plugins', '@configs']
const CONFIG_EXT = /\.(ya?ml|properties|json|json5|toml|conf|cfg|ini|txt|hocon)$/i

export function validateGlobList (v: unknown, what: string, max = 50): string[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) throw createError({ statusCode: 400, statusMessage: `${what}: a list` })
  const out: string[] = []
  for (const x of v) {
    const s = String(x ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
    if (!s) continue
    if (s.length > 200 || /[\0\r\n]/.test(s)) throw createError({ statusCode: 400, statusMessage: `${what}: entry too long` })
    if (s.startsWith('@')) { if (!INCLUDE_SHORTCUTS.includes(s)) throw createError({ statusCode: 400, statusMessage: `${what}: unknown shortcut ${s} (${INCLUDE_SHORTCUTS.join(', ')})` }) } else if (s.startsWith('/') || s.split('/').includes('..')) throw createError({ statusCode: 400, statusMessage: `${what}: "${s}" must be relative to the folder (no leading /, no ..)` })
    if (!out.includes(s)) out.push(s)
  }
  if (out.length > max) throw createError({ statusCode: 400, statusMessage: `${what}: at most ${max} entries` })
  return out
}

function hasWildcard (s: string): boolean { return /[*?[]/.test(s) }

/** Tests relative paths against exclude globs ("logs/**" also excludes the folder logs itself). */
export function backupExcluder (excludes: string[]): (rel: string, isDir: boolean) => boolean {
  const res = [...excludes, ...ALWAYS_EXCLUDED].map(globToRegex)
  return (rel, isDir) => res.some(r => r.test(rel) || (isDir && r.test(rel + '/x')))
}

function entries (dir: string): string[] {
  try { return readdirSync(dir) } catch { return [] }
}

function isDir (p: string): boolean {
  try { const st = lstatSync(p); return st.isDirectory() && !st.isSymbolicLink() } catch { return false }
}

/** Top-level folders with a level.dat (the active world, its dimensions in Bukkit layout and other worlds). */
function worldDirs (base: string): string[] {
  return entries(base).filter(n => isDir(join(base, n)) && existsSync(join(base, n, 'level.dat'))).sort()
}

function shortcut (base: string, s: string): string[] {
  if (s === '@worlds') return worldDirs(base)
  if (s === '@plugins') return ['plugins', 'mods'].filter(n => isDir(join(base, n)))
  // @configs: config files at the top, config/, and the files of each plugin folder (not their sub folders)
  const out = entries(base).filter(n => CONFIG_EXT.test(n) && !isDir(join(base, n)))
  if (isDir(join(base, 'config'))) out.push('config')
  for (const p of entries(join(base, 'plugins'))) {
    const d = join(base, 'plugins', p)
    if (!isDir(d)) continue
    for (const f of entries(d)) if (CONFIG_EXT.test(f) && !isDir(join(d, f))) out.push(`plugins/${p}/${f}`)
  }
  return out.sort()
}

/** Matches of a glob below base (a matching folder is taken whole). */
function expandGlob (base: string, glob: string, excluded: (rel: string, dir: boolean) => boolean): string[] {
  const re = globToRegex(glob)
  const out: string[] = []
  let budget = 200_000
  const walk = (rel: string) => {
    for (const n of entries(rel ? join(base, rel) : base)) {
      if (--budget < 0) throw createError({ statusCode: 400, statusMessage: `include "${glob}": too many files to look at` })
      const r = rel ? `${rel}/${n}` : n
      const dir = isDir(join(base, r))
      if (excluded(r, dir)) continue
      if (re.test(r)) { out.push(r); continue }
      if (dir) walk(r)
    }
  }
  walk('')
  return out
}

export interface BackupSelection { paths: string[]; missing: string[] }

/** The concrete paths of a selection ("." = the whole folder); entries that match nothing are reported. */
export function resolveSelection (base: string, include: string[], exclude: string[]): BackupSelection {
  if (!include.length || include.includes('.')) return { paths: ['.'], missing: [] }
  const excluded = backupExcluder(exclude)
  const found: string[] = []
  const missing: string[] = []
  for (const inc of include) {
    let list: string[]
    if (inc.startsWith('@')) list = shortcut(base, inc)
    else if (hasWildcard(inc)) list = expandGlob(base, inc, excluded)
    else list = existsSync(join(base, inc)) || isLink(join(base, inc)) ? [inc] : []
    if (!list.length) missing.push(inc)
    found.push(...list)
  }
  // nothing twice, nothing inside another entry
  const uniq = [...new Set(found)].sort()
  const paths = uniq.filter(p => !uniq.some(q => q !== p && p.startsWith(q + '/')))
  return { paths, missing }
}

function isLink (p: string): boolean {
  try { return lstatSync(p).isSymbolicLink() } catch { return false }
}

/** restic: absolute paths and --exclude patterns anchored at base (glob characters in base escaped). */
export function resticSelectionArgs (base: string, sel: BackupSelection, exclude: string[]): { paths: string[]; excludes: string[] } {
  const b = base.replace(/\/+$/, '')
  const esc = b.replace(/[*?[\]\\]/g, '\\$&')
  return {
    paths: sel.paths.map(p => (p === '.' ? b : `${b}/${p}`)),
    excludes: [...exclude, ...ALWAYS_EXCLUDED].flatMap(g => ['--exclude', `${esc}/${g}`])
  }
}

/** tar: every folder, file and link of the selection (relative), for "tar --no-recursion --null -T". */
export function archiveFileList (base: string, sel: BackupSelection, exclude: string[]): { list: string[]; bytes: number } {
  const excluded = backupExcluder(exclude)
  const list: string[] = []
  let bytes = 0
  const add = (rel: string) => {
    let st
    try { st = lstatSync(join(base, rel)) } catch { return }
    const dir = st.isDirectory()
    if (rel !== '.' && excluded(rel, dir)) return
    if (rel !== '.') list.push(rel)
    if (dir) for (const n of entries(join(base, rel)).sort()) add(rel === '.' ? n : `${rel}/${n}`)
    else if (st.isFile()) bytes += st.size
  }
  for (const p of sel.paths) {
    // parents of a nested path, so the archive has them with their permissions
    const parts = p.split('/')
    for (let i = 1; i < parts.length; i++) { const parent = parts.slice(0, i).join('/'); if (!list.includes(parent)) list.push(parent) }
    add(p)
  }
  return { list, bytes }
}

/** level-name of a server folder (for messages), "world" when not set. */
export function levelNameIn (base: string): string {
  try { return /^level-name=(.*)$/m.exec(readFileSync(join(base, 'server.properties'), 'utf8'))?.[1]?.trim() || 'world' } catch { return 'world' }
}
