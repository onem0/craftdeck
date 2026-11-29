// Updates of craftdeck itself – the program, never the network data.
//   channels: release (GitHub releases, SHA256SUMS), source (a local git checkout + branch: every new commit is an
//             update, built on this machine), branch (a branch on GitHub, mirrored and built on this machine), off
//   apply:    get/build -> verify sha256 -> install into <root>/versions/<id> -> smoke test the new build against copies
//             of config + database -> database snapshot -> switch <root>/current atomically -> restart only the panel
//             service (helper outside of the service) -> health check -> automatic way back on failure
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { basename, dirname, join } from 'node:path'

export interface UpdateCommit { sha: string; short: string; date: string; subject: string }
export interface AvailableUpdate {
  channel: UpdateConfig['channel']
  id: string // build id that will be installed, e.g. 0.3.1 or 0.3.1+1a2b3c4
  version: string
  commit?: string
  tag?: string
  notes?: string // release notes (markdown)
  commits?: UpdateCommit[]
  diverged?: boolean // the installed commit is not an ancestor of the new one
  publishedAt?: string
  asset?: { tarball: string; sums: string; name: string }
}
export interface UpdateResult { ok: boolean; from: string; to: string; at: string; rolledBack?: boolean; restoredDb?: boolean; error?: string; rollbackHealthy?: boolean }
interface UpdateStateData { checkedAt?: string; available?: AvailableUpdate | null; error?: string | null; lastResult?: UpdateResult | null; lastAuto?: string }

const STATE_KEY = 'updates.state'
const GITHUB_API = 'https://api.github.com'
const ASSET_HOSTS = ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'codeload.github.com']
let busy: string | null = null // job id of a running update
let startupOk = false
let startupError: string | null = null
const startedAt = new Date().toISOString()

export function markStartup (ok: boolean, error?: string): void { startupOk = ok; startupError = error || null }
export function systemVersion () {
  const b = buildInfo()
  return { name: 'craftdeck', version: b.version, id: b.id, commit: b.commit, repo: b.repo, builtAt: b.builtAt, startupOk, startupError, startedAt, managed: !!programRoot() }
}

export function updateState (): UpdateStateData {
  try { return JSON.parse(getSetting(STATE_KEY) || '{}') } catch { return {} }
}
function saveState (patch: Partial<UpdateStateData>): UpdateStateData {
  const s = { ...updateState(), ...patch }
  setSetting(STATE_KEY, JSON.stringify(s))
  return s
}

const ua = () => `craftdeck-updater/${buildInfo().version}`
function cfg (): UpdateConfig { return getConfig().updates }
function repoOf (c: UpdateConfig): string {
  const r = c.repo || buildInfo().repo
  if (!r || !/^[\w.-]+\/[\w.-]+$/.test(r)) throw createError({ statusCode: 400, statusMessage: 'No GitHub repository configured for updates (settings: repo = owner/name)' })
  return r
}

// ---------------------------------------------------------------- versions

/** Compares x.y.z versions (pre-release/build suffixes ignored); >0 if a is newer. */
export function compareVersions (a: string, b: string): number {
  const p = (v: string) => v.replace(/^v/, '').split(/[+-]/)[0]!.split('.').map(n => Number(n) || 0)
  const [x, y] = [p(a), p(b)]
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0)
  return 0
}

// ---------------------------------------------------------------- check

async function getJsonFrom (url: string): Promise<any> {
  const r = await fetch(url, { headers: { 'user-agent': ua(), accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20000) })
  if (!r.ok) throw createError({ statusCode: 502, statusMessage: `${new URL(url).host}: HTTP ${r.status}` })
  return r.json()
}

async function checkRelease (c: UpdateConfig): Promise<AvailableUpdate | null> {
  const base = (c.apiBase || GITHUB_API).replace(/\/$/, '')
  const list = await getJsonFrom(`${base}/repos/${repoOf(c)}/releases?per_page=20`) as any[]
  const rel = list.find(r => !r.draft && (c.prerelease || !r.prerelease))
  if (!rel) return null
  const version = String(rel.tag_name || '').replace(/^v/, '')
  if (!/^\d+\.\d+\.\d+([-+][\w.]+)?$/.test(version)) return null
  if (compareVersions(version, buildInfo().version) <= 0) return null
  const tarball = (rel.assets || []).find((a: any) => a.name === `craftdeck-${version}.tar.gz`)
  const sums = (rel.assets || []).find((a: any) => a.name === 'SHA256SUMS')
  if (!tarball || !sums) throw createError({ statusCode: 502, statusMessage: `release ${rel.tag_name} has no craftdeck-${version}.tar.gz or SHA256SUMS` })
  return {
    channel: 'release', id: version, version, tag: rel.tag_name, notes: String(rel.body || '').slice(0, 20000), publishedAt: rel.published_at,
    asset: { tarball: tarball.browser_download_url, sums: sums.browser_download_url, name: tarball.name }
  }
}

async function git (dir: string, args: string[], timeout = 60000): Promise<string> {
  const r = await tryRun('git', ['-C', dir, ...args], { timeout })
  if (!r.ok) throw createError({ statusCode: 500, statusMessage: `git ${args[0]}: ${(r.stderr || r.stdout).trim().split('\n').pop()}` })
  return r.stdout.trim()
}

/** The git directory a source/branch update is built from (for "branch" a bare mirror inside the program root). */
async function gitSource (c: UpdateConfig, fetch: boolean): Promise<string> {
  if (c.channel === 'source') {
    if (!c.sourceDir || !existsSync(join(c.sourceDir, '.git'))) throw createError({ statusCode: 400, statusMessage: 'source channel: sourceDir must be a git checkout' })
    return c.sourceDir
  }
  const root = programRoot()
  if (!root) throw createError({ statusCode: 409, statusMessage: 'branch channel needs an installation with a versions folder' })
  const mirror = join(root, 'build', 'mirror.git')
  const url = c.repoUrl || `https://github.com/${repoOf(c)}.git`
  if (!existsSync(mirror)) {
    mkdirSync(join(root, 'build'), { recursive: true })
    const r = await tryRun('git', ['clone', '--bare', '--single-branch', '--branch', c.branch, url, mirror], { timeout: 300000 })
    if (!r.ok) { rmSync(mirror, { recursive: true, force: true }); throw createError({ statusCode: 502, statusMessage: `git clone: ${r.stderr.trim().split('\n').pop()}` }) }
  } else if (fetch) {
    await git(mirror, ['remote', 'set-url', 'origin', url])
    await git(mirror, ['fetch', '--prune', 'origin', `+refs/heads/${c.branch}:refs/heads/${c.branch}`], 300000)
  }
  return mirror
}

async function checkGit (c: UpdateConfig): Promise<AvailableUpdate | null> {
  const dir = await gitSource(c, true)
  const head = await git(dir, ['rev-parse', '--verify', `refs/heads/${c.branch}^{commit}`])
  const installed = buildInfo().commit
  if (head === installed) return null
  let diverged = false
  let range = `${installed}..${head}`
  if (!installed || !(await tryRun('git', ['-C', dir, 'merge-base', '--is-ancestor', installed, head])).ok) { diverged = true; range = head }
  const log = await git(dir, ['log', '--format=%H%x09%h%x09%cI%x09%s', '-n', diverged ? '10' : '100', range])
  const commits = log ? log.split('\n').map((l) => { const [sha, short, date, subject] = l.split('\t'); return { sha: sha!, short: short!, date: date!, subject: subject || '' } }) : []
  if (!diverged && !commits.length) return null
  let version = buildInfo().version
  try { version = JSON.parse(await git(dir, ['show', `${head}:panel/package.json`])).version || version } catch {}
  return { channel: c.channel, id: `${version}+${head.slice(0, 7)}`, version, commit: head, commits, diverged }
}

/** Looks for an update on the configured channel and remembers the result. */
export async function checkForUpdate (who: Actor | null = null): Promise<UpdateStateData> {
  const c = cfg()
  if (c.channel === 'off') return saveState({ checkedAt: new Date().toISOString(), available: null, error: null })
  try {
    const available = c.channel === 'release' ? await checkRelease(c) : await checkGit(c)
    const prev = updateState().available
    const s = saveState({ checkedAt: new Date().toISOString(), available, error: null })
    if (available && available.id !== prev?.id && who) audit(who, 'update.found', available.id, { channel: c.channel })
    return s
  } catch (e: any) {
    return saveState({ checkedAt: new Date().toISOString(), error: e?.statusMessage || e?.message || String(e) })
  }
}

// ---------------------------------------------------------------- get / build

async function download (url: string, target: string, allowedHosts: string[], maxBytes: number): Promise<void> {
  let current = url
  for (let hop = 0; hop < 5; hop++) {
    const u = new URL(current)
    if (!allowedHosts.includes(u.host)) throw createError({ statusCode: 400, statusMessage: `downloads from ${u.host} are not allowed` })
    const r = await fetch(current, { headers: { 'user-agent': ua(), accept: 'application/octet-stream' }, redirect: 'manual', signal: AbortSignal.timeout(600000) })
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { current = new URL(r.headers.get('location')!, current).toString(); continue }
    if (!r.ok || !r.body) throw createError({ statusCode: 502, statusMessage: `download ${u.host}: HTTP ${r.status}` })
    mkdirSync(join(target, '..'), { recursive: true })
    const out = createWriteStream(target + '.part')
    let bytes = 0
    try {
      for await (const chunk of r.body as any as AsyncIterable<Uint8Array>) {
        bytes += chunk.length
        if (bytes > maxBytes) throw createError({ statusCode: 413, statusMessage: 'download too large' })
        if (!out.write(chunk)) await new Promise<void>(res => out.once('drain', () => res()))
      }
    } finally {
      await new Promise<void>(res => out.end(() => res()))
    }
    renameSync(target + '.part', target)
    return
  }
  throw createError({ statusCode: 502, statusMessage: 'too many redirects' })
}

function sha256File (file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    const s = createReadStream(file)
    s.on('data', (d) => { h.update(d) }).on('end', () => resolve(h.digest('hex'))).on('error', reject)
  })
}

/** Checks the tarball against SHA256SUMS (the file must be listed). */
async function verifySums (tarball: string, sumsFile: string, job: Job): Promise<void> {
  const name = basename(tarball)
  const line = readFileSync(sumsFile, 'utf8').split('\n').map(l => l.trim().split(/\s+\*?/)).find(([, n]) => n === name)
  if (!line || !/^[0-9a-f]{64}$/.test(line[0]!)) throw createError({ statusCode: 502, statusMessage: `${name} is not listed in SHA256SUMS` })
  const got = await sha256File(tarball)
  if (got !== line[0]) throw createError({ statusCode: 502, statusMessage: `sha256 mismatch for ${name} – rejected` })
  jobLog(job, `sha256 verified (${got.slice(0, 16)}…)`)
}

/** Runs a command outside of the panel's memory limit (own systemd scope) and streams its output into the job. */
function runBuild (cmd: string, args: string[], opts: { cwd: string; env: Record<string, string>; timeout: number }, job: Job): Promise<void> {
  return new Promise((resolve, reject) => {
    const scoped = !!process.env.INVOCATION_ID
    const p = spawn(scoped ? 'systemd-run' : cmd, scoped ? ['--user', '--scope', '--quiet', '--collect', '--', cmd, ...args] : args,
      // node/npx/pnpm next to the running node (systemd services often have no nvm in PATH)
      { cwd: opts.cwd, env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH || '/usr/local/bin:/usr/bin:/bin'}`, ...opts.env }, stdio: ['ignore', 'pipe', 'pipe'] })
    const tail: string[] = []
    const errors: string[] = []
    const onData = (d: Buffer) => {
      for (const l of d.toString().split('\n')) {
        if (!l.trim()) continue
        tail.push(l); if (tail.length > 30) tail.shift()
        if (/\b(ERROR|error TS\d+|Error:|error:|FAILED|not found)\b/.test(l) && !/^\s+at /.test(l) && errors.length < 6) errors.push(l.trim())
        if (/^(== |OK: |✔|ERROR|Error|error|warning)/.test(l.trim())) jobLog(job, l.trim().slice(0, 300))
      }
    }
    p.stdout.on('data', onData)
    p.stderr.on('data', onData)
    const timer = setTimeout(() => { p.kill('SIGTERM') }, opts.timeout)
    p.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve()
      else reject(createError({ statusCode: 500, statusMessage: `build failed (exit ${code}): ${(errors.length ? errors : tail.filter(l => !/^\s+at /.test(l)).slice(-6)).join(' | ').slice(0, 900)}` }))
    })
    p.on('error', e => { clearTimeout(timer); reject(e) })
  })
}

/** Java build dependencies from this node's caches (avoids downloading Paper/Velocity for every build). */
function javaDeps (): Record<string, string> {
  const env: Record<string, string> = {}
  try {
    const paper = join(CACHE_DIR, 'paper')
    const rt = existsSync(paper) ? readdirSync(paper).filter(d => existsSync(join(paper, d, 'libraries'))).sort().pop() : null
    if (rt) { env.PAPER_LIBS = join(paper, rt, 'libraries'); env.MC_VERSION = rt.split('-')[0]! }
    const jars = join(CACHE_DIR, 'jars')
    const vel = existsSync(jars) ? readdirSync(jars).filter(f => /^velocity-.*\.jar$/.test(f)).sort().pop() : null
    if (vel) env.VELOCITY_JAR = join(jars, vel)
  } catch {}
  return env
}

/** Builds a package from a commit (source/branch channel): git archive -> scripts/release.sh. */
async function buildFromGit (c: UpdateConfig, u: AvailableUpdate, root: string, job: Job): Promise<{ tarball: string; sums: string }> {
  const dir = await gitSource(c, false)
  const work = join(root, 'build', `src-${u.id}`)
  const out = join(root, 'build', `out-${u.id}`)
  rmSync(work, { recursive: true, force: true })
  rmSync(out, { recursive: true, force: true })
  mkdirSync(work, { recursive: true })
  jobLog(job, `exporting ${u.commit!.slice(0, 7)} from ${c.channel === 'source' ? dir : 'the mirror'} …`)
  const ex = await tryRun('bash', ['-c', 'git -C "$1" archive --format=tar "$2" | tar -x -C "$3"', 'x', dir, u.commit!, work], { timeout: 120000 })
  if (!ex.ok) throw createError({ statusCode: 500, statusMessage: `git archive: ${ex.stderr.trim()}` })
  if (!existsSync(join(work, 'scripts', 'release.sh'))) throw createError({ statusCode: 500, statusMessage: 'scripts/release.sh missing in that commit' })
  jobLog(job, 'building (SDK, bridges, panel) – this takes a few minutes …')
  let repo = ''
  try { repo = repoOf(c) } catch {}
  try {
    await runBuild('bash', ['scripts/release.sh'], {
      cwd: work,
      env: { CRAFTDECK_BUILD_ID: u.id, CRAFTDECK_BUILD_COMMIT: u.commit!, CRAFTDECK_BUILD_REPO: repo, CRAFTDECK_RELEASE_OUT: out, CRAFTDECK_BUILD_CACHE: join(root, 'build', 'cache'), ...javaDeps() },
      timeout: 45 * 60000
    }, job)
  } catch (e) {
    rmSync(out, { recursive: true, force: true })
    throw e
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
  return { tarball: join(out, `craftdeck-${u.id}.tar.gz`), sums: join(out, 'SHA256SUMS') }
}

/** Unpacks a verified package into <root>/versions/<id>. */
async function installPackage (tarball: string, id: string, root: string, job: Job): Promise<string> {
  const staging = join(root, 'versions', `.staging-${id}`)
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(staging, { recursive: true })
  const r = await tryRun('tar', ['-xzf', tarball, '-C', staging, '--no-same-owner', '--no-same-permissions'], { timeout: 300000 })
  if (!r.ok) throw createError({ statusCode: 500, statusMessage: `unpack: ${r.stderr.trim()}` })
  const inner = readdirSync(staging)
  if (inner.length !== 1 || !existsSync(join(staging, inner[0]!, 'panel', 'bin', 'server.mjs'))) throw createError({ statusCode: 500, statusMessage: 'unexpected package layout' })
  const b = versionInfo(join(staging, inner[0]!))
  if (!b || b.id !== id) throw createError({ statusCode: 500, statusMessage: `package is ${b?.id || 'unknown'}, expected ${id}` })
  const target = join(root, 'versions', id)
  rmSync(target, { recursive: true, force: true })
  renameSync(join(staging, inner[0]!), target)
  rmSync(staging, { recursive: true, force: true })
  jobLog(job, `installed into versions/${id}`)
  return target
}

// ---------------------------------------------------------------- smoke test

function freePort (): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => { const p = (s.address() as any).port; s.close(() => resolve(p)) })
    s.on('error', reject)
  })
}

/**
 * Starts the new build on a free loopback port against COPIES of config and database in a temporary home (cloud
 * manager, scheduler and autostart off): it must start, migrate the database, answer the API and serve the UI.
 */
async function smokeTest (dir: string, id: string, root: string, job: Job): Promise<void> {
  const home = join(root, 'build', `smoke-${id}`)
  rmSync(home, { recursive: true, force: true })
  mkdirSync(join(home, 'data'), { recursive: true, mode: 0o700 })
  copyFileSync(CONFIG_FILE, join(home, 'config.json'))
  useDb().exec(`VACUUM INTO '${join(home, 'data', 'craftdeck.db').replace(/'/g, "''")}'`)
  const port = await freePort()
  // in its own scope like the builds: the panel service has a small memory limit
  const scoped = !!process.env.INVOCATION_ID
  const cmd = [process.execPath, join(dir, 'panel', 'bin', 'server.mjs')]
  const p = spawn(scoped ? 'systemd-run' : cmd[0]!, scoped ? ['--user', '--scope', '--quiet', '--collect', '--', ...cmd] : cmd.slice(1), {
    env: { ...process.env, CRAFTDECK_HOME: home, CRAFTDECK_PORT: String(port), CRAFTDECK_BIND: '127.0.0.1', CRAFTDECK_SMOKE: '1', NODE_ENV: 'production', INVOCATION_ID: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const out: string[] = []
  p.stdout.on('data', d => out.push(String(d)))
  p.stderr.on('data', d => out.push(String(d)))
  try {
    let v: any = null
    for (let i = 0; i < 60 && p.exitCode === null; i++) {
      await sleep(1000)
      try {
        const token = readFileSync(join(home, 'api-token'), 'utf8').trim()
        const r = await fetch(`http://127.0.0.1:${port}/api/v1/system/version`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3000) })
        if (r.ok) { v = await r.json(); break }
      } catch {}
    }
    if (!v) throw new Error(`the new build did not start: ${out.join('').trim().split('\n').slice(-4).join(' | ').slice(0, 600)}`)
    if (v.id !== id) throw new Error(`the new build reports ${v.id}, expected ${id}`)
    if (!v.startupOk) throw new Error(`startup of the new build failed: ${v.startupError || '?'}`)
    const ui = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(5000) })
    const html = await ui.text()
    if (!ui.ok || !html.includes('<div id="__nuxt"')) throw new Error(`the new build does not serve the UI (HTTP ${ui.status})`)
    const cli = await tryRun('env', [`CRAFTDECK_HOME=${home}`, `CRAFTDECK_URL=http://127.0.0.1:${port}`, process.execPath, join(dir, 'panel', 'cli', 'craftdeck.mjs'), 'version', '--json'], { timeout: 20000 })
    let cliId = ''
    try { cliId = JSON.parse(cli.stdout).id } catch {}
    if (!cli.ok || cliId !== id) throw new Error(`the new CLI fails: ${(cli.stderr || cli.stdout).trim().slice(0, 200)}`)
    jobLog(job, `smoke test passed (API, database migration, UI, CLI of ${id})`)
  } finally {
    p.kill('SIGTERM')
    await sleep(500)
    if (p.exitCode === null) p.kill('SIGKILL')
    rmSync(home, { recursive: true, force: true })
  }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

// ---------------------------------------------------------------- apply / rollback

function serviceName (): string | null {
  const s = process.env.CRAFTDECK_SERVICE
  return s && process.env.INVOCATION_ID && /^[\w@.-]{1,80}$/.test(s) ? s : null
}

function managedRoot (): string {
  const root = programRoot()
  if (!root || !programWritable(root)) throw createError({ statusCode: 409, statusMessage: 'craftdeck is not installed with a versions folder (or it is not writable) – reinstall with scripts/install.sh, see docs/updates.md' })
  return root
}

/** Restarts the panel service with the helper (outside of the service) – or tells the admin to do it. */
function restartInto (to: string, from: string, snapshot: string | null, job: Job, who: Actor): { restarting: boolean } {
  const service = serviceName()
  // with the helper, only its result counts; without (no systemd) the next start of `to` counts as success
  writeFileSync(join(DATA_DIR, 'update-pending.json'), JSON.stringify({ from, to, at: new Date().toISOString(), actor: who.actor, helper: !!service }) + '\n', { mode: 0o600 })
  if (!service) { jobLog(job, `${to} is active – restart the panel to run it (no systemd service detected)`); return { restarting: false } }
  const root = programRoot()!
  const helper = join(PROGRAM_DIR, 'panel', 'bin', 'update-helper.mjs') // the running (known good) version's helper
  const port = Number(process.env.CRAFTDECK_PORT || getConfig().panel.port)
  const unit = `${service}-update-${Date.now()}`
  const args = ['--user', '--collect', '--quiet', `--unit=${unit}`, process.execPath, helper, '--service', service, '--root', root, '--home', CRAFTDECK_HOME, '--to', to, '--from', from, '--port', String(port)]
  if (snapshot) args.push('--snapshot', snapshot)
  const p = spawn('systemd-run', args, { stdio: 'ignore', detached: true })
  p.unref()
  jobLog(job, `restarting the panel service "${service}" into ${to} (helper ${unit}); Minecraft services keep running`)
  return { restarting: true }
}

function snapshotDb (from: string): string {
  const dir = join(BACKUP_DIR, 'updates')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, `craftdeck-${from}-${new Date().toISOString().replace(/[:.]/g, '-')}.db`)
  useDb().exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`)
  // keep the last 5 snapshots
  const all = readdirSync(dir).filter(f => f.endsWith('.db')).map(f => join(dir, f)).sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs)
  for (const f of all.slice(0, Math.max(0, all.length - 5))) rmSync(f, { force: true })
  return file
}

export function updateBusy (): string | null { return busy }

/** Installs (if needed) and switches to an update, then restarts the panel. target: an available update or an installed version id. */
export function applyUpdate (who: Actor, target?: string): Job {
  if (busy) throw createError({ statusCode: 409, statusMessage: 'an update is already running' })
  const root = managedRoot()
  const job = startJob('update.apply', target || null, who, async (job) => {
    const cleanup: string[] = []
    try {
      const from = currentId(root) || buildInfo().id
      let id = target || ''
      let u: AvailableUpdate | null = null
      const installed = (x: string) => listVersions(root).some(v => v.id === x)
      if (!id || !installed(id)) {
        const s = target && !installed(target) ? await resolveTarget(target) : (updateState().available || (await checkForUpdate(who)).available)
        if (!s) throw createError({ statusCode: 404, statusMessage: target ? `${target} not found on the ${cfg().channel} channel` : 'no update available' })
        u = s
        id = s.id
      }
      job.target = id
      if (id === from && !target) throw createError({ statusCode: 409, statusMessage: `${id} is already active` })
      jobLog(job, `${from} -> ${id}`)
      let dir = join(root, 'versions', id)
      if (!installed(id)) {
        let pkg: { tarball: string; sums: string }
        if (u!.channel === 'release') {
          const dl = join(root, 'downloads', id)
          rmSync(dl, { recursive: true, force: true })
          cleanup.push(dl)
          const base = new URL(cfg().apiBase || GITHUB_API)
          const hosts = [...ASSET_HOSTS, base.host]
          jobLog(job, `downloading ${u!.asset!.name} …`)
          await download(u!.asset!.sums, join(dl, 'SHA256SUMS'), hosts, 1024 * 1024)
          await download(u!.asset!.tarball, join(dl, u!.asset!.name), hosts, 500 * 1024 * 1024)
          pkg = { tarball: join(dl, u!.asset!.name), sums: join(dl, 'SHA256SUMS') }
        } else {
          pkg = await buildFromGit(cfg(), u!, root, job)
        }
        await verifySums(pkg.tarball, pkg.sums, job)
        dir = await installPackage(pkg.tarball, id, root, job)
        rmSync(join(pkg.tarball, '..'), { recursive: true, force: true })
      } else jobLog(job, `${id} is already installed`)
      await smokeTest(dir, id, root, job)
      const snapshot = snapshotDb(from)
      jobLog(job, `database snapshot: ${basename(snapshot)}`)
      switchCurrent(id, `update by ${who.actor}`, root)
      if (cfg().skip && cfg().skip === id) updateConfig(c => { c.updates.skip = null })
      return { from, to: id, ...restartInto(id, from, snapshot, job, who) }
    } finally {
      for (const d of cleanup) rmSync(d, { recursive: true, force: true })
      busy = null
    }
  })
  busy = job.id
  return job
}

/** An explicit version on the channel: a release tag, or a commit-ish for source/branch. */
async function resolveTarget (target: string): Promise<AvailableUpdate | null> {
  const c = cfg()
  if (c.channel === 'release') {
    const base = (c.apiBase || GITHUB_API).replace(/\/$/, '')
    const tag = target.startsWith('v') ? target : `v${target}`
    if (!/^v[\w.+-]{1,40}$/.test(tag)) throw createError({ statusCode: 400, statusMessage: 'version' })
    const rel = await getJsonFrom(`${base}/repos/${repoOf(c)}/releases/tags/${encodeURIComponent(tag)}`)
    const version = tag.slice(1)
    const tarball = (rel.assets || []).find((a: any) => a.name === `craftdeck-${version}.tar.gz`)
    const sums = (rel.assets || []).find((a: any) => a.name === 'SHA256SUMS')
    if (!tarball || !sums) return null
    return { channel: 'release', id: version, version, tag, notes: rel.body, asset: { tarball: tarball.browser_download_url, sums: sums.browser_download_url, name: tarball.name } }
  }
  if (c.channel === 'off') return null
  if (!/^[\w./-]{1,100}$/.test(target) || target.includes('..')) throw createError({ statusCode: 400, statusMessage: 'commit' })
  const dir = await gitSource(c, true)
  const sha = await git(dir, ['rev-parse', '--verify', `${target}^{commit}`])
  let version = buildInfo().version
  try { version = JSON.parse(await git(dir, ['show', `${sha}:panel/package.json`])).version || version } catch {}
  return { channel: c.channel, id: `${version}+${sha.slice(0, 7)}`, version, commit: sha, commits: [] }
}

/** Goes back to an installed version (default: the previous one). The database is kept. */
export function rollbackUpdate (who: Actor, target?: string): Job {
  if (busy) throw createError({ statusCode: 409, statusMessage: 'an update is already running' })
  const root = managedRoot()
  const to = target || previousId(root)
  if (!to) throw createError({ statusCode: 404, statusMessage: 'no other installed version' })
  const job = startJob('update.rollback', to, who, async (job) => {
    try {
      const from = currentId(root) || buildInfo().id
      if (to === from) throw createError({ statusCode: 409, statusMessage: `${to} is already active` })
      await smokeTest(join(root, 'versions', to), to, root, job)
      switchCurrent(to, `rollback by ${who.actor}`, root)
      return { from, to, ...restartInto(to, from, null, job, who) }
    } finally {
      busy = null
    }
  })
  busy = job.id
  return job
}

export function skipUpdate (who: Actor, id?: string): string {
  const v = id || updateState().available?.id
  if (!v) throw createError({ statusCode: 404, statusMessage: 'nothing to skip' })
  updateConfig(c => { c.updates.skip = v })
  audit(who, 'update.skip', v, {})
  return v
}

// ---------------------------------------------------------------- start-up + timer

/**
 * Records the result of an update (audit entry, status) once: the helper's update-result.json – it arrives after the
 * restart, so this runs at start-up, on every status request and on a timer – or, for updates without the helper
 * (no systemd), the start of the version the update switched to. Prunes old versions after a success.
 */
export function recordUpdateResult (): void {
  const f = join(DATA_DIR, 'update-result.json')
  const pending = join(DATA_DIR, 'update-pending.json')
  let r: UpdateResult | null = null
  if (existsSync(f)) {
    try { r = JSON.parse(readFileSync(f, 'utf8')) } catch {}
    rmSync(f, { force: true })
    rmSync(pending, { force: true })
  } else if (existsSync(pending)) {
    let p: any = null
    try { p = JSON.parse(readFileSync(pending, 'utf8')) } catch {}
    if (p?.helper && Date.now() - Date.parse(p.at) < 15 * 60000) return // the helper will report
    if (p && p.to === buildInfo().id) r = { ok: true, from: p.from, to: p.to, at: new Date().toISOString() }
    else if (p) r = { ok: false, from: p.from, to: p.to, at: new Date().toISOString(), error: p.helper ? 'no result from the update helper' : `running ${buildInfo().id} instead` }
    rmSync(pending, { force: true })
  }
  if (!r) return
  saveState({ lastResult: r, ...(r.ok && updateState().available?.id === r.to ? { available: null } : {}) })
  audit({ source: 'system', actor: 'updater' }, 'update.result', r.to, { ...r }, r.ok, r.ok ? undefined : r.error)
  if (r.ok) { try { const removed = pruneVersions(cfg().keep); if (removed.length) console.log(`[craftdeck] removed old versions: ${removed.join(', ')}`) } catch {} }
}

function inWindow (w: string): boolean {
  const m = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(w)
  if (!m) return false
  const tz = getConfig().panel.timezone || 'UTC'
  const now = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date())
  const [h, mi] = now.split(':').map(Number)
  const t = h! * 60 + mi!
  const a = Number(m[1]) * 60 + Number(m[2])
  const b = Number(m[3]) * 60 + Number(m[4])
  return a <= b ? t >= a && t < b : t >= a || t < b
}

let timer: ReturnType<typeof setInterval> | null = null
/** Periodic check (and automatic installation inside the window, if enabled). */
export function startUpdateTimer (): void {
  if (timer) return
  const tick = async () => {
    const c = cfg()
    if (c.channel === 'off' || busy) return
    const s = updateState()
    const due = c.intervalMinutes > 0 && (!s.checkedAt || Date.now() - Date.parse(s.checkedAt) >= c.intervalMinutes * 60000)
    if (due) await checkForUpdate({ source: 'system', actor: 'updater' }).catch(() => {})
    const a = updateState().available
    if (a && c.autoInstall && a.id !== c.skip && inWindow(c.window) && programRoot()) {
      const today = new Date().toISOString().slice(0, 10)
      if (updateState().lastAuto === `${today}:${a.id}`) return // one attempt per version and day
      saveState({ lastAuto: `${today}:${a.id}` })
      try { applyUpdate({ source: 'system', actor: 'auto-update' }) } catch (e: any) { console.error('[craftdeck] auto-update', e?.message) }
    }
  }
  // leftovers of interrupted builds/tests (never the cache or the branch mirror)
  try {
    const b = programRoot() && join(programRoot()!, 'build')
    if (b && existsSync(b)) for (const d of readdirSync(b)) if (/^(src|out|smoke|unpack)-/.test(d) && Date.now() - statSync(join(b, d)).mtimeMs > 3600_000) rmSync(join(b, d), { recursive: true, force: true })
  } catch {}
  // the helper's result arrives a few seconds after this start
  let n = 0
  const early = setInterval(() => { try { recordUpdateResult() } catch {} if (++n >= 60) clearInterval(early) }, 5000)
  early.unref()
  setTimeout(() => { tick().catch(() => {}) }, 60000).unref()
  timer = setInterval(() => { tick().catch(() => {}) }, 5 * 60000)
  timer.unref()
}

// ---------------------------------------------------------------- settings

export function validateUpdateSettings (b: Partial<UpdateConfig>): UpdateConfig {
  const c = { ...cfg() }
  if (b.channel !== undefined) { if (!['release', 'source', 'branch', 'off'].includes(b.channel)) throw createError({ statusCode: 400, statusMessage: 'channel: release|source|branch|off' }); c.channel = b.channel }
  if (b.repo !== undefined) { if (b.repo && !/^[\w.-]{1,100}\/[\w.-]{1,100}$/.test(b.repo)) throw createError({ statusCode: 400, statusMessage: 'repo: owner/name' }); c.repo = b.repo || undefined }
  if (b.repoUrl !== undefined) { if (b.repoUrl && !/^(https:\/\/[\w.-]+\/[\w./-]+|\/[\w./-]+)$/.test(b.repoUrl)) throw createError({ statusCode: 400, statusMessage: 'repoUrl: https URL or absolute path' }); c.repoUrl = b.repoUrl || undefined }
  if (b.apiBase !== undefined) { if (b.apiBase && !/^(https:\/\/[\w.-]+(:\d+)?|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?)(\/[\w./-]*)?$/.test(b.apiBase)) throw createError({ statusCode: 400, statusMessage: 'apiBase: https URL (or http://127.0.0.1 for tests)' }); c.apiBase = b.apiBase || undefined }
  if (b.sourceDir !== undefined) {
    const d = b.sourceDir ? expandHome(String(b.sourceDir)) : ''
    if (d && (!d.startsWith('/') || !existsSync(join(d, '.git')))) throw createError({ statusCode: 400, statusMessage: 'sourceDir: absolute path of a git checkout' })
    c.sourceDir = d || undefined
  }
  if (b.branch !== undefined) { if (!/^[\w./-]{1,100}$/.test(String(b.branch)) || String(b.branch).includes('..')) throw createError({ statusCode: 400, statusMessage: 'branch' }); c.branch = String(b.branch) }
  if (b.intervalMinutes !== undefined) c.intervalMinutes = Math.max(0, Math.min(7 * 24 * 60, Math.round(Number(b.intervalMinutes) || 0)))
  if (b.autoInstall !== undefined) c.autoInstall = !!b.autoInstall
  if (b.window !== undefined) { if (!/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/.test(String(b.window))) throw createError({ statusCode: 400, statusMessage: 'window: HH:MM-HH:MM' }); c.window = String(b.window) }
  if (b.prerelease !== undefined) c.prerelease = !!b.prerelease
  if (b.keep !== undefined) c.keep = Math.max(2, Math.min(20, Math.round(Number(b.keep) || 3)))
  if (b.skip !== undefined) c.skip = b.skip ? String(b.skip).slice(0, 64) : null
  if (c.channel === 'source' && !c.sourceDir) throw createError({ statusCode: 400, statusMessage: 'the source channel needs sourceDir' })
  return c
}

/** Everything the panel and the CLI show about updates. */
export function updateStatus () {
  try { recordUpdateResult() } catch {}
  const root = programRoot()
  const s = updateState()
  const c = cfg()
  const available = s.available && s.available.id !== c.skip ? s.available : null
  return {
    installed: systemVersion(),
    managed: !!root && programWritable(root),
    root,
    service: serviceName(),
    config: c,
    checkedAt: s.checkedAt || null,
    error: s.error || null,
    available,
    skipped: s.available && s.available.id === c.skip ? s.available.id : null,
    lastResult: s.lastResult || null,
    busy,
    current: currentId(root),
    previous: previousId(root),
    versions: listVersions(root).map(v => ({ id: v.id, version: v.version, commit: v.commit, builtAt: v.builtAt, current: v.current, running: v.running, failed: v.failed })),
    bridges: bridgeStates().map(b => ({ service: b.service, state: b.state }))
  }
}

