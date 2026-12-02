// Sign-in for cloud drives (Google Drive, OneDrive, Dropbox) through rclone's own OAuth flow, from a panel that
// usually runs on another machine than the browser:
//  1. the panel starts "rclone authorize <type> --auth-no-open-browser" – rclone listens on 127.0.0.1:53682 of the
//     panel machine – and asks that listener for the sign-in page of the provider (its redirect)
//  2. the admin signs in; the provider sends the browser to http://127.0.0.1:53682/?code=… – on another machine that
//     page does not load, so the admin copies the address from the browser into the panel
//  3. the panel hands that address to rclone's listener, rclone fetches the token and prints it.
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'

interface OAuthSession { id: string; type: string; proc: ChildProcess; out: string; err: string; created: number; done: Promise<number> }

const PORT = 53682
let session: OAuthSession | null = null

function endSession (): void {
  if (session) { try { session.proc.kill('SIGTERM') } catch {} }
  session = null
}

const RCLONE_TYPE: Record<string, string> = { drive: 'drive', onedrive: 'onedrive', dropbox: 'dropbox' }

/** Starts a sign-in; returns the provider's sign-in address. */
export async function oauthStart (type: string, opts: { clientId?: string; clientSecret?: string } = {}): Promise<{ session: string; url: string }> {
  const rt = RCLONE_TYPE[type]
  if (!rt) throw createError({ statusCode: 400, statusMessage: `no sign-in for ${type}` })
  endSession()
  const bin = await backupTool('rclone')
  // options for the provider as rclone takes them (base64 JSON): Google Drive only for the files craftdeck creates
  const o: Record<string, string> = {}
  if (type === 'drive') o.scope = 'drive.file'
  if (opts.clientId) {
    if (!/^[\w.-]{8,200}$/.test(opts.clientId) || (opts.clientSecret && !/^[\w.-]{4,200}$/.test(opts.clientSecret))) throw createError({ statusCode: 400, statusMessage: 'client id / secret: invalid' })
    o.client_id = opts.clientId
    if (opts.clientSecret) o.client_secret = opts.clientSecret
  }
  const args = ['authorize', rt, ...(Object.keys(o).length ? [Buffer.from(JSON.stringify(o)).toString('base64url')] : []), '--auth-no-open-browser']
  const proc = spawn(bin, args, { env: toolEnv({ RCLONE_CONFIG: '/dev/null' }), stdio: ['ignore', 'pipe', 'pipe'] })
  const s: OAuthSession = { id: randomUUID(), type, proc, out: '', err: '', created: Date.now(), done: new Promise(res => proc.on('close', code => res(code ?? -1))) }
  proc.stdout!.on('data', (d: Buffer) => { s.out += d.toString(); if (s.out.length > 64 * 1024) s.out = s.out.slice(-32 * 1024) })
  proc.stderr!.on('data', (d: Buffer) => { s.err += d.toString(); if (s.err.length > 64 * 1024) s.err = s.err.slice(-32 * 1024) })
  session = s
  setTimeout(() => { if (session === s) endSession() }, 15 * 60_000).unref()
  // the local address rclone prints redirects to the provider
  let local: string | null = null
  for (let i = 0; i < 50 && !local; i++) {
    const m = /(http:\/\/127\.0\.0\.1:53682\/auth\?state=[\w-]+)/.exec(s.out + s.err)
    if (m) local = m[1]!
    else await sleep(200)
  }
  if (!local) { endSession(); throw createError({ statusCode: 502, statusMessage: `rclone did not start the sign-in (${(s.err.trim().split('\n').pop() || 'no output').slice(0, 200)})` }) }
  const r = await fetch(local, { redirect: 'manual', signal: AbortSignal.timeout(10_000) })
  const url = r.headers.get('location')
  if (!url || !/^https:\/\//.test(url)) { endSession(); throw createError({ statusCode: 502, statusMessage: 'rclone gave no sign-in address' }) }
  return { session: s.id, url }
}

/** Finishes a sign-in with the address the provider sent the browser to; returns the token (and drive details). */
export async function oauthFinish (id: string, redirect: string): Promise<{ token: string; options: Record<string, string> }> {
  const s = session
  if (!s || s.id !== id) throw createError({ statusCode: 409, statusMessage: 'this sign-in is no longer open – start it again' })
  let u: URL
  try { u = new URL(String(redirect).trim()) } catch { throw createError({ statusCode: 400, statusMessage: 'paste the whole address from the browser (it starts with http://127.0.0.1:53682/)' }) }
  if (!['127.0.0.1', 'localhost'].includes(u.hostname) || u.port !== String(PORT) || !u.searchParams.get('state')) throw createError({ statusCode: 400, statusMessage: 'that is not the address of the sign-in (http://127.0.0.1:53682/?state=…&code=…)' })
  if (u.searchParams.get('error')) { endSession(); throw createError({ statusCode: 400, statusMessage: `sign-in refused: ${u.searchParams.get('error_description') || u.searchParams.get('error')}` }) }
  if (!u.searchParams.get('code')) throw createError({ statusCode: 400, statusMessage: 'the address has no code – sign in first' })
  await fetch(`http://127.0.0.1:${PORT}/${u.search}`, { signal: AbortSignal.timeout(30_000) }).catch(() => null)
  const code = await Promise.race([s.done, sleep(30_000).then(() => -2)])
  const m = /--->\s*(\{[\s\S]*?\})\s*<---/.exec(s.out)
  endSession()
  if (code !== 0 || !m) throw createError({ statusCode: 502, statusMessage: `rclone could not get a token (${(s.err.trim().split('\n').pop() || `exit ${code}`).slice(0, 200)})` })
  const token = m[1]!.replace(/\s*\n\s*/g, '')
  const options: Record<string, string> = {}
  if (s.type === 'onedrive') {
    // OneDrive also needs the drive: the user's own one
    try {
      const at = JSON.parse(token).access_token
      const r = await fetch('https://graph.microsoft.com/v1.0/me/drive', { headers: { authorization: `Bearer ${at}` }, signal: AbortSignal.timeout(20_000) })
      const d = await r.json() as { id?: string; driveType?: string }
      if (d.id) { options.drive_id = d.id; options.drive_type = d.driveType || 'personal' }
    } catch {}
    if (!options.drive_id) throw createError({ statusCode: 502, statusMessage: 'signed in, but OneDrive did not say which drive to use' })
  }
  return { token, options }
}

export function oauthCancel (): void { endSession() }
