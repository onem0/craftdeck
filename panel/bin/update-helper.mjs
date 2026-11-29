#!/usr/bin/env node
// craftdeck update helper – runs outside of the panel service (started with systemd-run by the panel), so it survives
// the restart it triggers. It restarts ONLY the panel's systemd service (Minecraft services run in their own scopes),
// waits until the new version reports itself as healthy and otherwise switches back to the previous version
// (and restores the database snapshot if the new version changed the database schema).
//
//   update-helper.mjs --service craftdeck --root <program root> --home <CRAFTDECK_HOME> --to <id> --from <id>
//                     [--snapshot <db file>] [--port 8420] [--timeout 120]
// The result is written to <home>/data/update-result.json; the panel reads it on its next start.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

const args = {}
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1]
const { service, root, home, to, from } = args
const timeout = Number(args.timeout || 120) * 1000
if (!service || !root || !home || !to || !from) { console.error('missing arguments'); process.exit(2) }
const log = (m) => console.log(`[craftdeck-update] ${new Date().toISOString()} ${m}`)
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

function port () {
  if (args.port) return Number(args.port)
  try { return Number(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).panel?.port) || 8420 } catch { return 8420 }
}

function switchTo (id) {
  const tmp = join(root, `.current-helper-${process.pid}`)
  rmSync(tmp, { force: true })
  symlinkSync(join('versions', id), tmp)
  renameSync(tmp, join(root, 'current'))
  try {
    const f = join(root, 'history.json')
    const h = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : []
    h.push({ at: new Date().toISOString(), from: to, to: id, reason: 'automatic rollback (health check failed)' })
    writeFileSync(f, JSON.stringify(h.slice(-100), null, 2) + '\n')
  } catch {}
}

function systemctl (...a) {
  execFileSync('systemctl', ['--user', ...a], { stdio: 'inherit', timeout: 60000 })
}

/** Healthy = the panel answers with the expected build id and its startup went through. */
async function waitHealthy (id, ms) {
  const end = Date.now() + ms
  let last = ''
  while (Date.now() < end) {
    await sleep(2000)
    try {
      const token = readFileSync(join(home, 'api-token'), 'utf8').trim()
      const r = await fetch(`http://127.0.0.1:${port()}/api/v1/system/version`, { headers: { authorization: `Bearer ${token}`, 'x-craftdeck-client': 'cli' }, signal: AbortSignal.timeout(5000) })
      const j = await r.json()
      if (r.ok && j.id === id && j.startupOk === true) return { ok: true }
      last = r.ok ? `running ${j.id}, startup ${j.startupOk ? 'ok' : 'failed: ' + (j.startupError || '?')}` : `HTTP ${r.status}`
      if (r.ok && j.id === id && j.startupOk === false) break // started, but its startup failed – no need to wait longer
    } catch (e) { last = e.cause?.code || e.message }
  }
  return { ok: false, error: last || 'no answer' }
}

async function userVersion (file) {
  try {
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(file, { readOnly: true })
    const v = db.prepare('PRAGMA user_version').get().user_version
    db.close()
    return v
  } catch { return null }
}

function writeResult (r) {
  const f = join(home, 'data', 'update-result.json')
  writeFileSync(f + '.tmp', JSON.stringify({ ...r, from, to, at: new Date().toISOString() }, null, 2) + '\n', { mode: 0o600 })
  renameSync(f + '.tmp', f)
}

await sleep(1500) // let the panel answer the request that started the update
log(`restarting ${service} (${from} -> ${to})`)
try { systemctl('restart', service) } catch (e) { log(`restart failed: ${e.message}`) }
const h = await waitHealthy(to, timeout)
if (h.ok) {
  log(`${to} is healthy`)
  writeResult({ ok: true })
  process.exit(0)
}
log(`${to} is not healthy (${h.error}) – going back to ${from}`)
let restoredDb = false
const db = join(home, 'data', 'craftdeck.db')
if (args.snapshot && existsSync(args.snapshot)) {
  const [now, before] = [await userVersion(db), await userVersion(args.snapshot)]
  if (now !== null && before !== null && now !== before) {
    try { systemctl('stop', service) } catch {}
    for (const ext of ['-wal', '-shm']) rmSync(db + ext, { force: true })
    copyFileSync(args.snapshot, db)
    restoredDb = true
    log(`database restored from ${basename(args.snapshot)} (schema ${now} -> ${before})`)
  }
}
const cur = (() => { try { return basename(readlinkSync(join(root, 'current'))) } catch { return '' } })()
if (cur !== from) switchTo(from)
try { systemctl('restart', service) } catch (e) { log(`restart failed: ${e.message}`) }
const back = await waitHealthy(from, timeout)
writeResult({ ok: false, rolledBack: true, restoredDb, error: h.error, rollbackHealthy: back.ok })
log(back.ok ? `back on ${from}` : `${from} did not come back healthy either: ${back.error}`)
process.exit(back.ok ? 1 : 3)
