// Unit test of what a backup takes from a folder: include shortcuts (@worlds @plugins @configs), globs, excludes,
// and that restic (paths + --exclude) and an archive (tar file list) take exactly the same files.
//   RESTIC=<restic binary> node --experimental-strip-types --no-warnings test/unit/backup-select.ts
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { globToRegex } from '../../panel/server/utils/templates.ts'

// the panel's auto-imports
Object.assign(globalThis, { globToRegex, createError: (o: any) => Object.assign(new Error(o.statusMessage), o) })
const { resolveSelection, archiveFileList, resticSelectionArgs, validateGlobList, SERVER_DEFAULT_EXCLUDES } = await import('../../panel/server/utils/backup-select.ts')

let bad = 0
function check (name: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got), w = JSON.stringify(want)
  if (g !== w) bad++
  console.log(`${g === w ? 'OK   ' : 'FAIL '}${name}${g === w ? '' : `\n     got  ${g}\n     want ${w}`}`)
}

const root = mkdtempSync(join(tmpdir(), 'cd-select-'))
const base = join(root, 'srv [1]') // glob characters in the folder name must not matter
const files = [
  'server.properties', 'bukkit.yml', 'start.sh', 'paper.jar', 'usercache.json',
  'world/level.dat', 'world/region/r.0.0.mca', 'world/session.lock', 'world_nether/level.dat', 'world_nether/DIM-1/region/r.0.0.mca',
  'creative/level.dat', 'world-archive/old/level.dat.zip',
  'plugins/Foo.jar', 'plugins/Foo/config.yml', 'plugins/Foo/data/players.db', 'plugins/Foo/lang/de.yml', 'plugins/.paper-remapped/x.jar',
  'config/paper-global.yml', 'logs/latest.log', 'logs/2026-01-01.log.gz', 'libraries/a/b.jar', 'cache/mojang.jar', '.craftdeck/env', 'debug/x.txt'
]
for (const f of files) { mkdirSync(dirname(join(base, f)), { recursive: true }); writeFileSync(join(base, f), f) }
mkdirSync(join(base, 'emptydir'))
symlinkSync('/etc/passwd', join(base, 'link-out'))

const sel = (inc: string[], exc: string[] = SERVER_DEFAULT_EXCLUDES) => resolveSelection(base, inc, exc)
check('everything', sel([]).paths, ['.'])
check('@worlds = folders with level.dat', sel(['@worlds']).paths, ['creative', 'world', 'world_nether'])
check('@plugins', sel(['@plugins']).paths, ['plugins'])
check('@configs', sel(['@configs']).paths, ['bukkit.yml', 'config', 'plugins/Foo/config.yml', 'server.properties', 'usercache.json'])
check('glob plugins/*.jar', sel(['plugins/*.jar']).paths, ['plugins/Foo.jar'])
check('glob **/*.yml (excluded folders are not searched)', sel(['**/*.yml']).paths, ['bukkit.yml', 'config/paper-global.yml', 'plugins/Foo/config.yml', 'plugins/Foo/lang/de.yml'])
check('nested entries collapse into their parent', sel(['plugins', 'plugins/Foo/config.yml']).paths, ['plugins'])
check('missing entries are reported', sel(['world', 'nope', '@worlds']).missing, ['nope'])
let threw = ''
try { validateGlobList(['../etc'], 'include') } catch (e: any) { threw = e.message }
check('".." is refused', /relative/.test(threw), true)
try { threw = ''; validateGlobList(['/etc'], 'include') } catch (e: any) { threw = e.message }
check('absolute paths are refused', /relative/.test(threw), true)
try { threw = ''; validateGlobList(['@everything'], 'include') } catch (e: any) { threw = e.message }
check('unknown shortcuts are refused', /unknown shortcut/.test(threw), true)

const fileSet = (list: string[]) => list.filter(f => files.includes(f) || f === 'link-out').sort()
const all = archiveFileList(base, sel([]), SERVER_DEFAULT_EXCLUDES)
check('default excludes: logs, libraries, cache, session.lock, .craftdeck, debug, remapped plugins', fileSet(all.list), files.filter(f => !/^(logs|libraries|cache|\.craftdeck|debug)\/|session\.lock|\.paper-remapped/.test(f)).concat('link-out').sort())
check('the archive list has the empty folder', all.list.includes('emptydir'), true)

// restic must take the same files
const restic = process.env.RESTIC
if (!restic) console.log('SKIP comparison with restic (set RESTIC=<binary>)')
else {
  const env = { ...process.env, RESTIC_REPOSITORY: join(root, 'repo'), RESTIC_PASSWORD: 'test', RESTIC_CACHE_DIR: join(root, 'cache') }
  execFileSync(restic, ['init', '-q'], { env })
  const cases: [string, string[], string[]][] = [
    ['everything with the default excludes', [], SERVER_DEFAULT_EXCLUDES],
    ['@worlds without region files', ['@worlds'], ['**/region/**']],
    ['@configs', ['@configs'], SERVER_DEFAULT_EXCLUDES],
    ['plugins without jars', ['plugins'], ['plugins/*.jar', 'plugins/.paper-remapped/**']],
    ['**/*.yml', ['**/*.yml'], SERVER_DEFAULT_EXCLUDES]
  ]
  for (const [name, inc, exc] of cases) {
    const s = resolveSelection(base, inc, exc)
    const a = resticSelectionArgs(base, s, exc)
    const out = execFileSync(restic, ['backup', '--json', '-q', '--host', 't', ...a.excludes, '--', ...a.paths], { env }).toString()
    const id = out.split('\n').map(l => { try { return JSON.parse(l) } catch { return null } }).find(m => m?.message_type === 'summary')?.snapshot_id
    const ls = execFileSync(restic, ['ls', '--json', `${id}:${base}`], { env }).toString().split('\n').map(l => { try { return JSON.parse(l) } catch { return null } })
      .filter(m => m?.struct_type === 'node' && m.type !== 'dir').map(m => m.path.slice(1)).sort()
    check(`restic = archive: ${name}`, ls, archiveFileList(base, s, exc).list.filter(x => files.includes(x) || x === 'link-out').sort())
  }
}
rmSync(root, { recursive: true, force: true })
console.log(bad ? `RESULT: ${bad} FAILURES` : 'RESULT: all OK')
process.exit(bad ? 1 : 0)
