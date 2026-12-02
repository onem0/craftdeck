// Backup tools: restic (incremental mode: deduplicated, encrypted snapshots) and rclone (the connection to every
// storage: S3, SMB, SFTP, WebDAV, cloud drives; restic uses it through "rclone:"). Both are single binaries that
// craftdeck downloads into <home>/tools – version and SHA-256 per architecture are fixed here, nothing else is run.
// CRAFTDECK_RESTIC / CRAFTDECK_RCLONE point to other binaries (tests, machines without internet).
// Also: running processes and pipelines (tar | gzip | rclone rcat) with collected stderr and exit codes.
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, chmodSync, constants, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { unzipSync } from 'fflate'

export const TOOLS_DIR = join(CRAFTDECK_HOME, 'tools')

type GoArch = 'amd64' | 'arm64'
interface ToolDef { version: string; url: (a: GoArch) => string; sha256: Record<GoArch, string>; format: 'bz2' | 'zip'; member?: (a: GoArch) => string }

const TOOL_DEFS: Record<'restic' | 'rclone', ToolDef> = {
  restic: {
    version: '0.20.0',
    url: a => `https://github.com/restic/restic/releases/download/v0.20.0/restic_0.20.0_linux_${a}.bz2`,
    sha256: { amd64: '0ccd9fa7885074a24603b051e01bf9bd8b5e45d6a1791e9d9887e9e9372107f7', arm64: '1188daded239bccb5952a01d2ad33e77a0d3dc34f9d9fc1e7fdda618d44938ef' },
    format: 'bz2'
  },
  rclone: {
    version: '1.76.0',
    url: a => `https://downloads.rclone.org/v1.76.0/rclone-v1.76.0-linux-${a}.zip`,
    sha256: { amd64: 'b00f00b3266c3764413afe599d3ec316f6f43b3e0ea8a0bc1d186d2133e46df7', arm64: 'ee169016675e23a69d77240565133ff7dbc9b33d16fa8f7053d4af39f1eaeb78' },
    format: 'zip',
    member: a => `rclone-v1.76.0-linux-${a}/rclone`
  }
}
export type BackupToolName = keyof typeof TOOL_DEFS

const DOWNLOAD_START = ['github.com', 'downloads.rclone.org']

function goArch (): GoArch {
  if (process.arch === 'x64') return 'amd64'
  if (process.arch === 'arm64') return 'arm64'
  throw new Error(`backups need restic and rclone, which are not built for ${process.arch} here`)
}

function executable (p: string): boolean {
  try { accessSync(p, constants.X_OK); return true } catch { return false }
}

const installing = new Map<BackupToolName, Promise<string>>()

/** Path of the tool, downloaded (and checked against its fixed SHA-256) on first use. */
export async function backupTool (name: BackupToolName, job?: Job | null): Promise<string> {
  const override = process.env[name === 'restic' ? 'CRAFTDECK_RESTIC' : 'CRAFTDECK_RCLONE']
  if (override) {
    if (!override.startsWith('/') || !executable(override)) throw new Error(`${name}: ${override} is not an executable file`)
    return override
  }
  const def = TOOL_DEFS[name]
  const file = join(TOOLS_DIR, `${name}-${def.version}`)
  if (executable(file)) return file
  let p = installing.get(name)
  if (!p) {
    p = installTool(name, file, job).finally(() => installing.delete(name))
    installing.set(name, p)
  }
  return p
}

async function installTool (name: BackupToolName, file: string, job?: Job | null): Promise<string> {
  const def = TOOL_DEFS[name]
  const arch = goArch()
  const url = def.url(arch)
  if (!DOWNLOAD_START.includes(new URL(url).host)) throw new Error(`${name}: download host not allowed`)
  if (job) jobLog(job, `Downloading ${name} ${def.version} (${arch}) …`)
  const r = await fetch(url, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(300_000) })
  if (!r.ok || !r.body) throw new Error(`${name}: download failed (HTTP ${r.status})`)
  const chunks: Buffer[] = []
  let bytes = 0
  const h = createHash('sha256')
  for await (const c of r.body as any as AsyncIterable<Uint8Array>) {
    bytes += c.length
    if (bytes > 200 * 1024 * 1024) throw new Error(`${name}: download too large`)
    h.update(c)
    chunks.push(Buffer.from(c))
  }
  if (h.digest('hex') !== def.sha256[arch]) throw new Error(`${name}: SHA-256 of the download does not match – rejected`)
  const data = Buffer.concat(chunks)
  let bin: Buffer
  if (def.format === 'zip') {
    const member = def.member!(arch)
    const files = unzipSync(new Uint8Array(data), { filter: f => f.name === member })
    if (!files[member]) throw new Error(`${name}: ${member} not in the archive`)
    bin = Buffer.from(files[member]!)
  } else {
    const r2 = await backupProc('bzip2', ['-dc'], { input: data, maxOut: 256 * 1024 * 1024, binary: true }).catch((e) => { throw new Error(`${name}: bzip2 is needed to unpack it (${e.message})`) })
    if (r2.code !== 0) throw new Error(`${name}: bzip2: ${r2.stderr.trim() || `exit ${r2.code}`}`)
    bin = r2.stdoutBuf!
  }
  mkdirSync(TOOLS_DIR, { recursive: true, mode: 0o700 })
  writeFileSync(file + '.part', bin, { mode: 0o755 })
  chmodSync(file + '.part', 0o755)
  renameSync(file + '.part', file)
  // older versions of the same tool
  for (const f of readdirSync(TOOLS_DIR)) if (f.startsWith(`${name}-`) && join(TOOLS_DIR, f) !== file) rmSync(join(TOOLS_DIR, f), { force: true })
  if (job) jobLog(job, `${name} ${def.version} installed (SHA-256 checked)`)
  return file
}

/** Versions craftdeck uses and whether they are there (for the panel). */
export function backupToolsInfo () {
  return (Object.keys(TOOL_DEFS) as BackupToolName[]).map((n) => {
    const override = process.env[n === 'restic' ? 'CRAFTDECK_RESTIC' : 'CRAFTDECK_RCLONE']
    const file = override || join(TOOLS_DIR, `${n}-${TOOL_DEFS[n].version}`)
    return { name: n, version: TOOL_DEFS[n].version, installed: existsSync(file) && executable(file), override: !!override }
  })
}

// ---------------------------------------------------------------- processes

/** The environment of tool processes: nothing of the panel's own environment besides what tools need. */
export function toolEnv (extra: Record<string, string | undefined> = {}): Record<string, string> {
  const e: Record<string, string> = { PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin', HOME: process.env.HOME || CRAFTDECK_HOME, LANG: 'C.UTF-8', TMPDIR: process.env.TMPDIR || '/tmp' }
  for (const [k, v] of Object.entries(extra)) if (v !== undefined) e[k] = v
  return e
}

export interface ProcResult { code: number; signal: string | null; stdout: string; stderr: string; stdoutBuf?: Buffer }

export interface ProcOpts {
  env?: Record<string, string>
  cwd?: string
  input?: string | Buffer
  stdin?: Readable
  stdoutTo?: Writable // instead of collecting
  onLine?: (line: string) => void // stdout lines
  onErrLine?: (line: string) => void
  timeoutMs?: number
  maxOut?: number
  binary?: boolean // keep stdout as a Buffer
  signal?: AbortSignal
}

/** Runs a process; never throws for a non-zero exit (the caller decides), only when it cannot be started. */
export function backupProc (cmd: string, args: string[], opts: ProcOpts = {}): Promise<ProcResult> {
  return new Promise((resolve, reject) => {
    let p: ChildProcess
    try {
      p = spawn(cmd, args, { cwd: opts.cwd, env: opts.env || toolEnv(), stdio: [opts.input !== undefined || opts.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] })
    } catch (e: any) { reject(new Error(`${cmd}: ${e.message}`)); return }
    const max = opts.maxOut ?? 32 * 1024 * 1024
    const outChunks: Buffer[] = []
    let outLen = 0
    let err = ''
    let lineBuf = '', errBuf = ''
    const timer = opts.timeoutMs ? setTimeout(() => p.kill('SIGKILL'), opts.timeoutMs) : null
    const abort = () => p.kill('SIGTERM')
    opts.signal?.addEventListener('abort', abort, { once: true })
    if (opts.stdoutTo) p.stdout!.pipe(opts.stdoutTo)
    else {
      p.stdout!.on('data', (d: Buffer) => {
        if (outLen < max) { outChunks.push(d); outLen += d.length }
        if (opts.onLine) {
          lineBuf += d.toString('utf8')
          const lines = lineBuf.split('\n')
          lineBuf = lines.pop()!
          for (const l of lines) if (l.trim()) opts.onLine(l)
        }
      })
    }
    p.stderr!.on('data', (d: Buffer) => {
      err += d.toString('utf8')
      if (err.length > 256 * 1024) err = err.slice(-128 * 1024)
      if (opts.onErrLine) {
        errBuf += d.toString('utf8')
        const lines = errBuf.split('\n')
        errBuf = lines.pop()!
        for (const l of lines) if (l.trim()) opts.onErrLine(l)
      }
    })
    p.on('error', (e) => { if (timer) clearTimeout(timer); reject(new Error(`${cmd}: ${e.message}`)) })
    p.on('close', (code, signal) => {
      if (timer) clearTimeout(timer)
      opts.signal?.removeEventListener('abort', abort)
      if (opts.onLine && lineBuf.trim()) opts.onLine(lineBuf)
      const buf = Buffer.concat(outChunks)
      resolve({ code: code ?? -1, signal: signal || null, stdout: opts.binary ? '' : buf.toString('utf8'), stderr: err, stdoutBuf: opts.binary ? buf : undefined })
    })
    if (opts.stdin) { opts.stdin.pipe(p.stdin!); p.stdin!.on('error', () => {}) } else if (opts.input !== undefined) { p.stdin!.on('error', () => {}); p.stdin!.end(opts.input) }
  })
}

export interface PipeStep { cmd: string; args: string[]; env?: Record<string, string>; cwd?: string; okCodes?: number[] }

/**
 * Runs a pipeline (stdout of each step into stdin of the next). The last step's stdout goes to a file, a stream or
 * is collected. Rejects with the stderr of the first step that failed; okCodes: exit codes that count as success
 * (e.g. tar 1 = "file changed as we read it").
 */
export function backupPipeline (steps: PipeStep[], opts: { input?: string | Buffer; stdin?: Readable; toFile?: string; toStream?: Writable; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<{ codes: number[]; stderr: string[]; stdout: string }> {
  return new Promise((resolve, reject) => {
    const procs: ChildProcess[] = []
    const stderr: string[] = steps.map(() => '')
    const codes: (number | null)[] = steps.map(() => null)
    let out = ''
    let failed: Error | null = null
    const fileStream = opts.toFile ? createWriteStream(opts.toFile, { mode: 0o600 }) : null
    let pending = steps.length + (fileStream ? 1 : 0)
    const done = () => {
      if (--pending > 0) return
      if (timer) clearTimeout(timer)
      if (failed) return reject(failed)
      for (let i = 0; i < steps.length; i++) {
        const ok = [0, ...(steps[i]!.okCodes || [])]
        if (!ok.includes(codes[i] ?? -1)) {
          const msg = stderr[i]!.trim().split('\n').filter(Boolean).slice(-3).join(' – ') || `exit ${codes[i]}`
          return reject(new Error(`${steps[i]!.cmd.split('/').pop()}: ${msg}`))
        }
      }
      resolve({ codes: codes as number[], stderr, stdout: out })
    }
    const killAll = () => { for (const p of procs) { try { p.kill('SIGKILL') } catch {} } }
    const timer = opts.timeoutMs ? setTimeout(() => { failed = new Error('timed out'); killAll() }, opts.timeoutMs) : null
    opts.signal?.addEventListener('abort', () => { failed = new Error('cancelled'); killAll() }, { once: true })
    steps.forEach((s, i) => {
      const first = i === 0
      const last = i === steps.length - 1
      const p = spawn(s.cmd, s.args, { cwd: s.cwd, env: s.env || toolEnv(), stdio: [first && opts.input === undefined && !opts.stdin ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
      procs.push(p)
      p.stderr!.on('data', (d: Buffer) => { stderr[i] += d.toString('utf8'); if (stderr[i]!.length > 128 * 1024) stderr[i] = stderr[i]!.slice(-64 * 1024) })
      p.on('error', (e) => { failed ||= new Error(`${s.cmd}: ${e.message}`); killAll() })
      p.on('close', (code) => {
        codes[i] = code ?? -1
        // a step that failed: the rest of the pipeline cannot succeed
        if (code !== 0 && !(s.okCodes || []).includes(code ?? -1)) killAll()
        done()
      })
      p.stdin?.on('error', () => {})
      if (first && opts.input !== undefined) p.stdin!.end(opts.input)
      if (first && opts.stdin) opts.stdin.pipe(p.stdin!)
      if (!first) procs[i - 1]!.stdout!.pipe(p.stdin!)
      if (last) {
        if (fileStream) { p.stdout!.pipe(fileStream); fileStream.on('close', done); fileStream.on('error', (e) => { failed ||= e; killAll() }) } else if (opts.toStream) p.stdout!.pipe(opts.toStream)
        else p.stdout!.on('data', (d: Buffer) => { if (out.length < 4 * 1024 * 1024) out += d.toString('utf8') })
      }
    })
  })
}

// ---------------------------------------------------------------- restic / rclone

export interface ResticRepo {
  repository: string // "/path/restic" or "rclone:t_<id>:<path>/restic"
  password: string
  rcloneConfig: string | null // rclone.conf for "rclone:" repositories
}

/** The meaning of restic's exit codes (restic ≥ 0.17). */
export function resticError (r: ProcResult, what: string): Error {
  const last = r.stderr.trim().split('\n').filter(l => l && !/^\s*$/.test(l)).slice(-2).join(' – ')
  if (r.code === 10) return new Error(`${what}: there is no backup repository at this target yet`)
  if (r.code === 12) return new Error(`${what}: wrong key for the backup repository at this target`)
  if (r.code === 11) return new Error(`${what}: the backup repository is locked by another run (${last})`)
  return new Error(`${what}: ${last || `restic exited with ${r.code}`}`)
}

/** Runs restic against a repository (password only in the environment). */
export async function restic (repo: ResticRepo, args: string[], opts: ProcOpts = {}): Promise<ProcResult> {
  const bin = await backupTool('restic')
  const extra: string[] = []
  if (repo.repository.startsWith('rclone:')) extra.push('-o', `rclone.program=${await backupTool('rclone')}`)
  const env = toolEnv({
    RESTIC_REPOSITORY: repo.repository,
    RESTIC_PASSWORD: repo.password,
    RESTIC_CACHE_DIR: join(CACHE_DIR, 'restic'),
    RESTIC_PROGRESS_FPS: '0.1',
    RCLONE_CONFIG: repo.rcloneConfig || undefined,
    ...(opts.env || {})
  })
  return backupProc(bin, [...extra, ...args], { ...opts, env })
}

/** Runs rclone with a configuration file (or none for local paths). */
export async function rclone (config: string | null, args: string[], opts: ProcOpts = {}): Promise<ProcResult> {
  const bin = await backupTool('rclone')
  return backupProc(bin, args, { ...opts, env: toolEnv({ RCLONE_CONFIG: config || '/dev/null', ...(opts.env || {}) }) })
}

export function rcloneError (r: ProcResult, what: string): Error {
  const lines = r.stderr.trim().split('\n').map(l => l.replace(/^\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d\s+(ERROR|NOTICE|CRITICAL)\s*:\s*/, '')).filter(Boolean)
  return new Error(`${what}: ${lines.slice(-2).join(' – ') || `rclone exited with ${r.code}`}`)
}

/** Steps of a compressor for archives. */
export function compressStep (c: 'gzip' | 'zstd'): PipeStep {
  return c === 'zstd' ? { cmd: 'zstd', args: ['-q', '-3', '-T0', '-c'] } : { cmd: 'gzip', args: ['-6', '-c'] }
}
export function decompressStep (c: 'gzip' | 'zstd'): PipeStep {
  return c === 'zstd' ? { cmd: 'zstd', args: ['-q', '-d', '-c'] } : { cmd: 'gzip', args: ['-d', '-c'] }
}
