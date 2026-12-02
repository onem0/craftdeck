#!/usr/bin/env node
// Backups end to end against a TEST panel (never a production network): targets (local folder, S3, WebDAV, SFTP –
// the remote ones are fake servers of "rclone serve" on 127.0.0.1), plans in both modes, retention, browsing,
// downloads, restores (partial, full, "only what the backup holds"), safety backups before risky calls, the
// recovery kit, and that no credential ends up in config.json, API answers or the audit log.
//
//   CRAFTDECK_HOME=<test home> RCLONE=<rclone binary> [SMB=user:password@host:port/share] node test/backup-test.mjs [--keep]
//
// SMB: an optional Samba share for the SMB target, e.g. a container:
//   docker run -d --rm --name cd-test-samba -p 127.0.0.1:14450:445 dperson/samba -p -u "bk;Pass-123" -s "backup;/share;yes;no;no;bk"
//   SMB=bk:Pass-123@127.0.0.1:14450/backup
//
// The test registers a standalone server "bktest" (a folder with a fake world, not started) and removes it again.
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const HOME = process.env.CRAFTDECK_HOME
if (!HOME) { console.error('CRAFTDECK_HOME of a test panel required'); process.exit(2) }
const cfg = JSON.parse(readFileSync(join(HOME, 'config.json'), 'utf8'))
const PORT = cfg.panel?.port
if (!PORT || PORT === 8420) { console.error('refusing to run against port 8420 (production) – use a test panel'); process.exit(2) }
const BASE = `http://127.0.0.1:${PORT}/api/v1`
const TOKEN = readFileSync(join(HOME, 'api-token'), 'utf8').trim()
const RCLONE = process.env.RCLONE || join(HOME, 'tools', 'rclone-1.76.0')
const KEEP = process.argv.includes('--keep')
const W = join(process.env.TEST_TMP || tmpdir(), `cd-backup-test-${randomBytes(3).toString('hex')}`)
const SECRET = 'S3cr3t-' + randomBytes(6).toString('hex')
let failed = 0
const procs = []

function ok (cond, what, info = '') { if (cond) console.log(`  ✔ ${what}`); else { failed++; console.log(`  ✘ ${what}${info ? ` -> ${info}` : ''}`) } }
async function api (method, path, body, opts = {}) {
  const r = await fetch(BASE + path, { method, headers: { authorization: 'Bearer ' + TOKEN, 'x-craftdeck-client': 'cli', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined })
  if (opts.raw) return r
  const text = await r.text()
  let data = text
  try { data = JSON.parse(text) } catch {}
  if (!r.ok && !opts.soft) throw new Error(`${method} ${path}: ${r.status} ${data?.statusMessage || text}`)
  return opts.soft ? { status: r.status, data } : data
}
async function job (j, soft = false) {
  for (;;) {
    const x = await api('GET', `/jobs/${j.id}`)
    if (x.state !== 'running') {
      if (x.state === 'failed' && !soft) throw new Error(`job ${x.title}: ${x.error}\n${x.log.map(l => '    ' + l.msg).join('\n')}`)
      return x
    }
    await new Promise(r => setTimeout(r, 300))
  }
}
const md5 = f => createHash('md5').update(readFileSync(f)).digest('hex')
function serve (kind, port, extra) {
  const dir = join(W, `serve-${kind}`)
  mkdirSync(join(dir, 'bucket1'), { recursive: true })
  const p = spawn(RCLONE, ['serve', kind, dir, '--addr', `127.0.0.1:${port}`, ...extra], { stdio: 'ignore', env: { ...process.env, RCLONE_CONFIG: '/dev/null' } })
  procs.push(p)
  return dir
}
const wait = ms => new Promise(r => setTimeout(r, ms))

async function main () {
  mkdirSync(W, { recursive: true })
  console.log(`work folder ${W}`)
  // ------------------------------------------------------------ a server folder
  const SRV = join(W, 'srv')
  mkdirSync(join(SRV, 'world', 'region'), { recursive: true })
  mkdirSync(join(SRV, 'world_nether'), { recursive: true })
  mkdirSync(join(SRV, 'plugins', 'Foo'), { recursive: true })
  mkdirSync(join(SRV, 'logs'), { recursive: true })
  mkdirSync(join(SRV, 'libraries'), { recursive: true })
  writeFileSync(join(SRV, 'server.properties'), 'level-name=world\nserver-port=31077\nenable-rcon=false\n')
  writeFileSync(join(SRV, 'world', 'level.dat'), 'level')
  writeFileSync(join(SRV, 'world', 'region', 'r.0.0.mca'), randomBytes(300_000))
  writeFileSync(join(SRV, 'world_nether', 'level.dat'), 'nether')
  writeFileSync(join(SRV, 'plugins', 'Foo', 'config.yml'), 'a: 1\n')
  writeFileSync(join(SRV, 'plugins', 'Foo.jar'), randomBytes(40_000))
  writeFileSync(join(SRV, 'logs', 'latest.log'), 'log')
  writeFileSync(join(SRV, 'libraries', 'lib.jar'), 'lib')
  writeFileSync(join(SRV, 'start.sh'), '#!/bin/sh\necho test\n', { mode: 0o755 })
  const region = md5(join(SRV, 'world', 'region', 'r.0.0.mca'))
  await api('DELETE', '/servers/bktest/registry', {}, { soft: true })
  await api('POST', '/servers/register', { id: 'bktest', name: 'Backup test', type: 'paper', dir: SRV, port: 31077 })

  // ------------------------------------------------------------ targets
  console.log('targets')
  serve('s3', 18941, ['--auth-key', `AKTEST,${SECRET}`])
  serve('webdav', 18942, ['--user', 'dav', '--pass', SECRET])
  serve('sftp', 18943, ['--user', 'sftp', '--pass', SECRET])
  await wait(2000)
  const mk = async (b) => (await job(await api('POST', '/backups/targets', b))).result
  const local = await mk({ id: 'bt-local', name: 'Test local', type: 'local', path: join(W, 'local-target') })
  const s3 = await mk({ id: 'bt-s3', name: 'Test S3', type: 's3', path: 'bucket1/cd', options: { provider: 'Rclone', endpoint: 'http://127.0.0.1:18941', access_key_id: 'AKTEST' }, secrets: { secret_access_key: SECRET } })
  const dav = await mk({ id: 'bt-dav', name: 'Test WebDAV', type: 'webdav', path: 'cd', options: { url: 'http://127.0.0.1:18942', vendor: 'other', user: 'dav' }, secrets: { pass: SECRET } })
  const sftp = await mk({ id: 'bt-sftp', name: 'Test SFTP', type: 'sftp', path: 'cd', options: { host: '127.0.0.1', port: '18943', user: 'sftp' }, secrets: { pass: SECRET } })
  ok(local.state.initialized && s3.state.initialized && dav.state.initialized && sftp.state.initialized, 'four targets created, repositories initialised')
  ok(sftp.state.hostKey && /^SHA256:/.test(sftp.state.hostKey), 'SFTP host key pinned')
  const wrong = await api('POST', '/backups/targets', { id: 'bt-bad', name: 'Bad', type: 's3', path: 'bucket1/x', options: { provider: 'Rclone', endpoint: 'http://127.0.0.1:18941', access_key_id: 'AKTEST' }, secrets: { secret_access_key: 'wrong' } })
  ok((await job(wrong, true)).state === 'failed', 'a target with wrong credentials is refused')
  ok(!(await api('GET', '/backups')).targets.some(t => t.id === 'bt-bad'), '… and not stored')

  // ------------------------------------------------------------ incremental plan
  console.log('incremental plan')
  await api('POST', '/backups/plans', { id: 'bt-inc', name: 'Test incremental', sources: ['server:bktest'], targets: ['bt-local', 'bt-s3', 'bt-sftp'], retention: { last: 2 }, schedule: null })
  await job(await api('POST', '/backups/plans/bt-inc/run', {}))
  let snaps = await api('GET', '/backups/snapshots?source=server:bktest')
  ok(['bt-local', 'bt-s3', 'bt-sftp'].every(t => snaps.some(s => s.target === t && s.kind === 'restic')), 'a snapshot on every target of the plan')
  const top = await api('GET', `/backups/files?target=bt-s3&snapshot=${snaps.find(s => s.target === 'bt-s3').id}&path=.`)
  const names = top.map(x => x.name).sort().join(',')
  ok(names === 'plugins,server.properties,start.sh,world,world_nether', `default excludes leave out logs and libraries (${names})`)
  const run2 = await job(await api('POST', '/backups/plans/bt-inc/run', {}))
  const runs = await api('GET', '/backups/runs?plan=bt-inc&limit=4')
  ok(runs.every(r => r.state === 'done') && runs.filter(r => r.target === 'bt-local')[0].bytes_added < 20_000, `the second backup stores (almost) nothing new (${runs[0].bytes_added} bytes)`)
  await job(await api('POST', '/backups/plans/bt-inc/run', {}))
  snaps = await api('GET', '/backups/snapshots?source=server:bktest&target=bt-local')
  ok(snaps.filter(s => s.plan === 'bt-inc').length === 2, `retention "last 2" keeps two snapshots (${snaps.length})`)
  void run2

  // ------------------------------------------------------------ restores
  console.log('restores')
  const snap = (await api('GET', '/backups/snapshots?source=server:bktest&target=bt-sftp')).find(s => s.plan === 'bt-inc')
  rmSync(join(SRV, 'world', 'region', 'r.0.0.mca'))
  writeFileSync(join(SRV, 'world', 'level.dat'), 'broken')
  writeFileSync(join(SRV, 'world', 'extra.txt'), 'new')
  writeFileSync(join(SRV, 'plugins', 'Foo', 'config.yml'), 'a: 2\n')
  await job(await api('POST', '/backups/restore', { target: 'bt-sftp', snapshot: snap.id, paths: ['world'] }))
  ok(existsSync(join(SRV, 'world', 'region', 'r.0.0.mca')) && md5(join(SRV, 'world', 'region', 'r.0.0.mca')) === region, 'partial restore: the region file is back')
  ok(readFileSync(join(SRV, 'world', 'level.dat'), 'utf8') === 'level' && !existsSync(join(SRV, 'world', 'extra.txt')), 'partial restore: world replaced as a whole')
  ok(readFileSync(join(SRV, 'plugins', 'Foo', 'config.yml'), 'utf8') === 'a: 2\n', 'partial restore: everything else untouched')
  ok(existsSync(join(SRV, 'logs', 'latest.log')) && existsSync(join(SRV, 'libraries', 'lib.jar')), 'excluded folders are left alone')
  const safety = await api('GET', '/backups/runs?source=server:bktest&kind=backup&limit=20')
  ok(safety.some(r => r.reason === 'safety:restore' && r.state === 'done'), 'a safety backup was made before the restore')
  ok(!readdirSync(SRV).some(n => n.startsWith('.craftdeck-restore-')), 'no staging folder left')

  // ------------------------------------------------------------ archive plan (configs only)
  console.log('archive plan')
  await api('POST', '/backups/plans', { id: 'bt-arc', name: 'Test archive', sources: ['server:bktest'], targets: ['bt-s3', 'bt-dav'], mode: 'archive', compression: 'gzip', include: ['@configs'], retention: { last: 3 }, schedule: null })
  await job(await api('POST', '/backups/plans/bt-arc/run', {}))
  const arc = (await api('GET', '/backups/snapshots?source=server:bktest&target=bt-s3')).find(s => s.kind === 'archive')
  ok(!!arc && /\.tar\.gz$/.test(arc.id), `archive stored (${arc?.id})`)
  ok((await api('GET', '/backups/snapshots?source=server:bktest&target=bt-dav')).some(s => s.kind === 'archive'), 'archive stored on WebDAV too')
  const dl = await api('GET', `/backups/download?target=bt-s3&snapshot=${encodeURIComponent(arc.id)}`, undefined, { raw: true })
  const tgz = join(W, 'dl.tar.gz')
  writeFileSync(tgz, Buffer.from(await dl.arrayBuffer()))
  const list = execFileSync('tar', ['-tzf', tgz]).toString().split('\n').filter(Boolean)
  ok(list.includes('plugins/Foo/config.yml') && list.includes('server.properties') && !list.includes('plugins/Foo.jar'), 'the archive holds the configs only and opens with plain tar')
  writeFileSync(join(SRV, 'plugins', 'Foo', 'config.yml'), 'a: 3\n')
  await job(await api('POST', '/backups/restore', { target: 'bt-s3', snapshot: arc.id }))
  ok(readFileSync(join(SRV, 'plugins', 'Foo', 'config.yml'), 'utf8') === 'a: 2\n', 'full restore of the configs archive: config back')
  ok(existsSync(join(SRV, 'plugins', 'Foo.jar')), 'full restore of a configs backup keeps the plugin jars (only what the backup holds is replaced)')
  ok(existsSync(join(SRV, 'world', 'region', 'r.0.0.mca')), '… and the world')
  ok((await api('GET', '/backups/snapshots?source=server:bktest&target=bt-s3')).filter(s => s.kind === 'archive').length === 1, 'the signature file is not listed as a backup')

  // archives are signed: one changed (or put there) by someone else is never unpacked
  const arcFile = join(W, 'serve-s3', 'bucket1', 'cd', 'archives', arc.id)
  ok(existsSync(arcFile + '.sig'), 'the archive has a signature next to it')
  writeFileSync(join(SRV, 'plugins', 'Foo', 'config.yml'), 'a: 4\n')
  const orig = readFileSync(arcFile)
  // a valid archive with other content in its place (what someone with the target's credentials could do)
  const evilDir = join(W, 'evil')
  mkdirSync(join(evilDir, 'plugins', 'Foo'), { recursive: true })
  writeFileSync(join(evilDir, 'plugins', 'Foo', 'config.yml'), 'a: evil\n')
  writeFileSync(join(evilDir, '.craftdeck-backup.json'), JSON.stringify({ craftdeck: 'backup', version: 1, paths: ['plugins/Foo/config.yml'] }))
  execFileSync('tar', ['-czf', arcFile, '-C', evilDir, '.craftdeck-backup.json', 'plugins/Foo/config.yml'])
  const tam = await job(await api('POST', '/backups/restore', { target: 'bt-s3', snapshot: arc.id, safety: false }), true)
  ok(tam.state === 'failed' && /signature/.test(tam.error) && readFileSync(join(SRV, 'plugins', 'Foo', 'config.yml'), 'utf8') === 'a: 4\n', 'a changed archive is refused and nothing is restored', `${tam.state} ${tam.error} ${tam.log?.slice(-4).map(l => l.msg).join(' | ')}`)
  writeFileSync(arcFile, orig)
  rmSync(arcFile + '.sig')
  const uns = await job(await api('POST', '/backups/restore', { target: 'bt-s3', snapshot: arc.id, safety: false }), true)
  ok(uns.state === 'failed' && /no \(valid\) signature/.test(uns.error), 'an archive without signature is refused', uns.error)
  // a genuine archive copied to another place (e.g. passed off as a newer one) does not fit its signature there
  const later = arc.id.replace(/\d{8}T\d{6}Z/, '20991231T235959Z')
  const davFile = join(W, 'serve-webdav', 'cd', 'archives', (await api('GET', '/backups/snapshots?source=server:bktest&target=bt-dav')).find(s => s.kind === 'archive').id)
  // through the S3 server (it caches its listing), like someone with the bucket's credentials would
  const s3remote = `:s3,provider=Rclone,endpoint='http://127.0.0.1:18941',access_key_id=AKTEST,secret_access_key=${SECRET}:bucket1/cd/archives/`
  execFileSync(RCLONE, ['copyto', davFile, s3remote + later], { env: { ...process.env, RCLONE_CONFIG: '/dev/null' } })
  execFileSync(RCLONE, ['copyto', davFile + '.sig', s3remote + later + '.sig'], { env: { ...process.env, RCLONE_CONFIG: '/dev/null' } })
  await api('GET', '/backups/snapshots?target=bt-s3&refresh=1')
  const rep = await job(await api('POST', '/backups/restore', { target: 'bt-s3', snapshot: later, safety: false }), true)
  ok(rep.state === 'failed' && /signed for another place/.test(rep.error), 'a genuine archive under another name is refused (the signature covers its path)', rep.error)
  for (const f of [later, later + '.sig']) execFileSync(RCLONE, ['deletefile', s3remote + f], { env: { ...process.env, RCLONE_CONFIG: '/dev/null' } })
  await api('GET', '/backups/snapshots?target=bt-s3&refresh=1')
  const davArc = (await api('GET', '/backups/snapshots?source=server:bktest&target=bt-dav')).find(s => s.kind === 'archive')
  await job(await api('POST', '/backups/restore', { target: 'bt-dav', snapshot: davArc.id, safety: false }))
  ok(readFileSync(join(SRV, 'plugins', 'Foo', 'config.yml'), 'utf8') === 'a: 2\n', 'the signed copy on WebDAV restores fine')

  const cda = await api('POST', '/backups/plans', { id: 'bt-cda', name: 'craftdeck archive', sources: ['craftdeck'], targets: ['bt-local'], mode: 'archive', schedule: null }, { soft: true })
  ok(cda.status === 400 && /only backed up incrementally/.test(cda.data?.statusMessage || ''), '"craftdeck itself" cannot go into an (unencrypted) archive')

  // ------------------------------------------------------------ download of an incremental backup
  const zr = await api('GET', `/backups/download?target=bt-local&snapshot=${snaps[0].id}&path=plugins`, undefined, { raw: true })
  const zip = Buffer.from(await zr.arrayBuffer())
  ok(zr.headers.get('content-type') === 'application/zip' && zip.subarray(0, 2).toString() === 'PK', 'a folder of an incremental backup downloads as ZIP')

  // ------------------------------------------------------------ safety backups before risky calls
  console.log('safety backups')
  await api('PUT', '/backups/safety', { on: { worldChange: true }, minIntervalMinutes: 10 })
  const before = (await api('GET', '/backups/runs?source=server:bktest&kind=backup&limit=50')).filter(r => r.reason.startsWith('safety:')).length
  await api('POST', '/servers/bktest/worlds/switch', { name: 'world_nether' })
  await api('POST', '/servers/bktest/worlds/switch', { name: 'world' })
  const after = (await api('GET', '/backups/runs?source=server:bktest&kind=backup&limit=50')).filter(r => r.reason.startsWith('safety:')).length
  ok(after === before, `no new safety backup within the interval after the restore (${before} → ${after})`)
  await api('PUT', '/backups/safety', { minIntervalMinutes: 0 })
  const wc = async () => (await api('GET', '/backups/runs?source=server:bktest&kind=backup&limit=200')).filter(r => r.reason === 'safety:worldChange').length
  const wc0 = await wc()
  await api('POST', '/servers/bktest/worlds/switch', { name: 'world_nether' })
  ok(await wc() === wc0 + 1, 'a world switch makes a safety backup first')
  await api('POST', '/servers/bktest/worlds/switch', { name: 'world' })
  await api('PUT', '/backups/safety', { on: { worldChange: false }, minIntervalMinutes: 10 })

  // ------------------------------------------------------------ SMB (optional)
  const smb = /^([^:]+):([^@]+)@([^:/]+):(\d+)\/(.+)$/.exec(process.env.SMB || '')
  if (!smb) console.log('SMB: skipped (set SMB=user:password@host:port/share)')
  else {
    console.log('SMB')
    const t = await job(await api('POST', '/backups/targets', { id: 'bt-smb', name: 'Test SMB', type: 'smb', path: `${smb[5]}/cd-test`, options: { host: smb[3], port: smb[4], user: smb[1] }, secrets: { pass: smb[2] } }), true)
    ok(t.state === 'done', `SMB target created ${t.error || ''}`)
    await api('POST', '/backups/plans', { id: 'bt-smb', name: 'Test SMB', sources: ['server:bktest'], targets: ['bt-smb'], include: ['@configs'], schedule: null })
    await job(await api('POST', '/backups/plans/bt-smb/run', {}))
    const ss = (await api('GET', '/backups/snapshots?target=bt-smb')).find(x => x.plan === 'bt-smb')
    ok(!!ss, 'incremental backup on the SMB share')
    writeFileSync(join(SRV, 'server.properties'), 'changed\n')
    await job(await api('POST', '/backups/restore', { target: 'bt-smb', snapshot: ss.id, paths: ['server.properties'] }))
    ok(readFileSync(join(SRV, 'server.properties'), 'utf8').startsWith('level-name=world'), 'restore from the SMB share')
    await api('DELETE', '/backups/plans/bt-smb')
  }

  // ------------------------------------------------------------ MCP
  console.log('MCP')
  const mcpWas = (await api('GET', '/mcp')).enabled
  await api('PUT', '/mcp', { enabled: true })
  const tok = await api('POST', '/mcp/tokens', { name: 'bt-mcp', permissions: { 'backups.read': {}, 'backups.run': { targets: ['bt-inc'] } } })
  let rid = 0
  const mcp = async (name, args = {}) => {
    const r = await fetch(`http://127.0.0.1:${PORT}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${tok.secret}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json', 'mcp-protocol-version': '2025-06-18' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method: 'tools/call', params: { name, arguments: args } }) })
    const d = await r.json()
    return { error: d.error, isError: !!d.result?.isError, text: d.result?.content?.[0]?.text || '' }
  }
  try {
    const l = await mcp('list_backups')
    ok(!l.isError && l.text.includes('bt-inc') && !l.text.includes(SECRET), 'MCP list_backups works and shows no credentials')
    const r1 = await mcp('run_backup', { plan: 'bt-inc' })
    ok(!r1.isError, `MCP run_backup for the allowed plan (${r1.text.slice(0, 80)})`)
    const r2 = await mcp('run_backup', { plan: 'bt-arc' })
    ok(r2.isError && /Not allowed/.test(r2.text), 'MCP run_backup refused for another plan')
    const r3 = await mcp('restore_backup', { plan: 'bt-inc' })
    ok(!!r3.error || r3.isError, 'there is no restore tool')
  } finally {
    await api('DELETE', `/mcp/tokens/${tok.id}`).catch(() => {})
    await api('PUT', '/mcp', { enabled: mcpWas })
  }

  // ------------------------------------------------------------ recovery kit
  console.log('recovery kit')
  const kit = await api('GET', '/backups/targets/bt-s3/kit')
  ok(kit.craftdeck === 'backup-recovery-kit' && kit.key && kit.rclone.includes('secret_access_key'), 'the kit holds key and credentials')
  await api('DELETE', '/backups/plans/bt-arc')
  await api('PUT', '/backups/plans/bt-inc', { targets: ['bt-local', 'bt-sftp'] })
  await api('DELETE', '/backups/targets/bt-s3')
  const imp = await job(await api('POST', '/backups/kit', kit))
  ok(imp.result.id === 'bt-s3' && imp.log.some(l => /backup\(s\) found/.test(l.msg)), 'importing the kit brings the target back with its backups')
  const bad = await job(await api('POST', '/backups/kit', { ...kit, target: { ...kit.target, id: 'bt-s3b' }, key: 'wrong-key-123' }), true)
  ok(bad.state === 'failed' && /wrong key/.test(bad.error), 'a kit with the wrong key is refused')
  // a kit is a file from outside: rclone options that run commands or read files must not come in with it
  const marker = join(W, 'pwned')
  const evil = { ...kit, target: { ...kit.target, id: 'bt-s3c' }, rclone: kit.rclone.trimEnd() + `\nssh = sh -c 'touch ${marker}'\nbearer_token_command = touch ${marker}\nkey_file = /etc/passwd\nenv_auth = true\n` }
  const ev = await job(await api('POST', '/backups/kit', evil), true)
  const sec = readFileSync(join(HOME, 'secrets', 'backup', 'rclone.conf'), 'utf8').split(/\n(?=\[)/).find(x => x.startsWith('[t_bt-s3c]')) || ''
  ok(ev.state === 'done' && sec.includes('secret_access_key') && !/^(ssh|bearer_token_command|key_file) =/m.test(sec) && /^env_auth = false$/m.test(sec), 'an imported kit only brings the options craftdeck uses (no ssh, bearer_token_command, key_file; env_auth stays off)')
  ok(!existsSync(marker), '… and nothing of it ran')

  // ------------------------------------------------------------ secrets
  console.log('secrets')
  const conf = readFileSync(join(HOME, 'config.json'), 'utf8')
  ok(!conf.includes(SECRET), 'no credential in config.json')
  const overview = JSON.stringify(await api('GET', '/backups'))
  ok(!overview.includes(SECRET) && !overview.includes(kit.key), 'no credential or key in the overview')
  const audit = JSON.stringify(await api('GET', '/audit?limit=500'))
  ok(!audit.includes(SECRET) && !audit.includes(kit.key), 'no credential or key in the audit log')
  const rc = readFileSync(join(HOME, 'secrets', 'backup', 'rclone.conf'), 'utf8')
  ok(!rc.includes(`pass = ${SECRET}`), 'WebDAV/SFTP passwords are stored obscured')
}

async function cleanup () {
  for (const p of procs) p.kill()
  if (KEEP) { console.log(`kept: ${W}`); return }
  for (const id of ['bt-inc', 'bt-arc', 'bt-smb']) await api('DELETE', `/backups/plans/${id}`, {}, { soft: true })
  for (const id of ['bt-local', 'bt-s3', 'bt-dav', 'bt-sftp', 'bt-s3b', 'bt-s3c', 'bt-smb']) await api('DELETE', `/backups/targets/${id}`, {}, { soft: true })
  await api('DELETE', '/servers/bktest/registry', {}, { soft: true })
  rmSync(W, { recursive: true, force: true })
}

main().catch((e) => { failed++; console.error(e.message) }).finally(async () => {
  await cleanup().catch(e => console.error('cleanup:', e.message))
  console.log(failed ? `${failed} check(s) failed` : 'all backup checks passed')
  process.exit(failed ? 1 : 0)
})
