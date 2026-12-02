// Installing a remote node over SSH (docs/nodes.md):
//  1. look at the machine (user, architecture, tools, Java, Node.js) – the first connection pins its host key
//  2. as root (or with sudo): missing packages (tmux, rsync, curl), a user "craftdeck" with the panel's key, linger
//  3. as that user: Node.js and Java into the node folder when the machine has no fitting ones (downloads checked
//     against the published SHA-256), the craftdeck program (rsync of this version), agent token, systemd user unit
//  4. the panel connects (SSH tunnel), sends the node its configuration and keeps the agent on its own version.
// Running services are never touched: a repair or an update only replaces the program and restarts the agent.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { hostname } from 'node:os'

const SERVICE_USER = 'craftdeck'
const NODE_MIN = [22, 13]

const shq = (v: string) => `'${String(v).replace(/'/g, `'\\''`)}'`

function run (cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    p.stdout.on('data', d => { out += d })
    p.stderr.on('data', d => { err += d })
    p.on('error', e => reject(new Error(`${cmd}: ${e.message}`)))
    p.on('close', code => code === 0 ? resolve(out) : reject(new Error(`${cmd}: ${err.trim() || `exit ${code}`}`)))
  })
}

export function unitName (n: NodeEntry): string { return `craftdeck-node-${n.id}.service` }

/** The panel's key pair for a node: made on first use when the key file is the panel's own (nodes/<id>/id_ed25519). */
export async function nodePublicKey (n: NodeEntry, create = true): Promise<string | null> {
  const key = n.remote!.keyFile
  if (!existsSync(key)) {
    if (!create || key !== join(nodeDir(n.id), 'id_ed25519')) return null
    mkdirSync(nodeDir(n.id), { recursive: true, mode: 0o700 })
    await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', `craftdeck@${hostname()}:${n.id}`, '-f', key])
    chmodSync(key, 0o600)
  }
  if (existsSync(key + '.pub')) return readFileSync(key + '.pub', 'utf8').trim()
  return (await run('ssh-keygen', ['-y', '-f', key])).trim()
}

/** Forgets the pinned host key (after the node was reinstalled); the next connection pins the new one. */
export function resetHostKey (n: NodeEntry): void {
  rmSync(knownHostsFile(n.id), { force: true })
  updateConfig(c => { const x = c.cloud.nodes.find(y => y.id === n.id); if (x?.remote) delete x.remote.hostKey })
}

async function hostKeyFingerprint (n: NodeEntry): Promise<string | null> {
  if (!existsSync(knownHostsFile(n.id))) return null
  const out = await run('ssh-keygen', ['-l', '-f', knownHostsFile(n.id)]).catch(() => '')
  return /(SHA256:\S+)/.exec(out)?.[1] || null
}

function kv (text: string): Record<string, string> {
  const o: Record<string, string> = {}
  for (const l of text.split('\n')) { const m = /^([a-z_]+)=(.*)$/.exec(l.trim()); if (m) o[m[1]!] = m[2]! }
  return o
}

const DETECT = `
echo "uid=$(id -u)"; echo "user=$(id -un)"; echo "home=$HOME"; echo "arch=$(uname -m)"
echo "os=$( . /etc/os-release 2>/dev/null; echo "\${ID:-unknown} \${VERSION_ID:-}")"
for c in tmux rsync curl tar gzip bzip2 zstd systemctl loginctl sudo; do if command -v $c >/dev/null 2>&1; then echo "has_$c=1"; else echo "has_$c=0"; fi; done
if command -v apt-get >/dev/null 2>&1; then echo pm=apt; elif command -v dnf >/dev/null 2>&1; then echo pm=dnf; elif command -v yum >/dev/null 2>&1; then echo pm=yum; elif command -v pacman >/dev/null 2>&1; then echo pm=pacman; elif command -v zypper >/dev/null 2>&1; then echo pm=zypper; else echo pm=none; fi
if command -v java >/dev/null 2>&1; then java -version 2>&1 | sed -n 's/.*version "\\([0-9][0-9]*\\).*/java=\\1/p' | head -1; echo "java_path=$(command -v java)"; fi
if command -v node >/dev/null 2>&1; then echo "node=$(node -v)"; echo "node_path=$(command -v node)"; fi
if [ "$(id -u)" != 0 ]; then if sudo -n true 2>/dev/null; then echo sudo=1; else echo sudo=0; fi; fi
`

function nodeVersionOk (v: string | undefined): boolean {
  const m = /^v?(\d+)\.(\d+)/.exec(v || '')
  if (!m) return false
  const [a, b] = [Number(m[1]), Number(m[2])]
  return a > NODE_MIN[0]! || (a === NODE_MIN[0] && b >= NODE_MIN[1]!)
}

/** Node.js of the panel's own version for the node's architecture, with its SHA-256 from nodejs.org. */
async function nodeDownload (arch: string): Promise<{ url: string; sha256: string }> {
  const a = arch === 'x86_64' ? 'x64' : arch === 'aarch64' || arch === 'arm64' ? 'arm64' : null
  if (!a) throw new Error(`no Node.js build for ${arch}`)
  const v = process.version
  const file = `node-${v}-linux-${a}.tar.gz`
  const sums = await (await fetch(`https://nodejs.org/dist/${v}/SHASUMS256.txt`, { signal: AbortSignal.timeout(30_000) })).text()
  const line = sums.split('\n').find(l => l.trim().endsWith(`  ${file}`))
  const sha256 = line?.split(/\s+/)[0]
  if (!sha256 || !/^[0-9a-f]{64}$/.test(sha256)) throw new Error(`no checksum for ${file} on nodejs.org`)
  return { url: `https://nodejs.org/dist/${v}/${file}`, sha256 }
}

/** Eclipse Temurin (JRE, else JDK) of a Java major version for the node's architecture, with its SHA-256 (Adoptium API). */
async function javaDownload (major: number, arch: string): Promise<{ url: string; sha256: string; name: string }> {
  const a = arch === 'x86_64' ? 'x64' : arch === 'aarch64' || arch === 'arm64' ? 'aarch64' : null
  if (!a) throw new Error(`no Java build for ${arch}`)
  for (const image of ['jre', 'jdk']) {
    const r = await fetch(`https://api.adoptium.net/v3/assets/latest/${major}/hotspot?architecture=${a}&image_type=${image}&os=linux&vendor=eclipse`, { signal: AbortSignal.timeout(30_000) })
    if (!r.ok) continue
    const list = await r.json() as any[]
    const pkg = list?.[0]?.binary?.package
    if (pkg?.link && /^[0-9a-f]{64}$/.test(pkg.checksum) && /^https:\/\//.test(pkg.link)) return { url: pkg.link, sha256: pkg.checksum, name: pkg.name }
  }
  throw new Error(`no Eclipse Temurin ${major} for linux/${a} found (api.adoptium.net)`)
}

function step (job: Job, msg: string): void { jobLog(job, msg) }

/** Installs (or repairs) the agent on a node. */
export async function installNode (id: string, job: Job): Promise<void> {
  let n = getNode(id)
  if (!n.remote) throw new Error('the local node needs no installation')
  const r = n.remote
  for (const t of ['ssh', 'ssh-keygen', 'rsync']) await run('sh', ['-c', `command -v ${t}`]).catch(() => { throw new Error(`${t} is missing on the panel machine (install openssh-client and rsync)`) })
  const pub = await nodePublicKey(n)
  if (!pub) throw new Error(`key file ${r.keyFile} not found`)
  mkdirSync(nodeDir(n.id), { recursive: true, mode: 0o700 })

  // 1. the machine
  step(job, `Connecting to ${r.user}@${r.host}:${r.sshPort} …`)
  const login = kv((await sshExec(n, 'sh -s', { user: r.user, input: DETECT, acceptNew: !r.hostKey, timeoutMs: 60_000 })).stdout)
  const fp = await hostKeyFingerprint(n)
  if (fp) step(job, `host key ${fp}${r.hostKey ? '' : ' (pinned now)'}`)
  step(job, `${login.os} on ${login.arch}, logged in as ${login.user} (uid ${login.uid})`)
  if (login.has_systemctl !== '1') throw new Error('the node needs systemd (no systemctl found)')
  const root = login.uid === '0'
  const sudo = !root && login.sudo === '1'
  const serviceUser = root ? SERVICE_USER : login.user!

  // 2. packages, user, linger (root or sudo)
  const missing = ['tmux', 'rsync', 'curl', 'tar', 'gzip'].filter(c => login[`has_${c}`] !== '1')
  if (missing.length && !root && !sudo) throw new Error(`missing on the node: ${missing.join(', ')} – install them (or log in as root / a user with passwordless sudo)`)
  // backups need bzip2 (to unpack restic) and zstd (zstd archives) – installed when we may, else only a warning
  const optional = ['bzip2', 'zstd'].filter(c => login[`has_${c}`] !== '1')
  if (optional.length && (root || sudo)) missing.push(...optional)
  else if (optional.length) step(job, `note: ${optional.join(', ')} missing on the node – backups of its services need ${optional.join(' and ')}`)
  {
    const pkgs = [...missing, 'ca-certificates']
    const script = [
      'set -e',
      `SUDO=""; [ "$(id -u)" = 0 ] || SUDO="sudo -n"`,
      `PM=${shq(login.pm || 'none')}`,
      missing.length
        ? `case "$PM" in
  apt) $SUDO env DEBIAN_FRONTEND=noninteractive apt-get update -qq && $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ${pkgs.join(' ')} ;;
  dnf) $SUDO dnf install -y -q ${pkgs.join(' ')} ;;
  yum) $SUDO yum install -y -q ${pkgs.join(' ')} ;;
  pacman) $SUDO pacman -Sy --noconfirm --needed ${pkgs.join(' ')} ;;
  zypper) $SUDO zypper --non-interactive install ${pkgs.join(' ')} ;;
  *) echo "no package manager found – install ${missing.join(' ')}" >&2; exit 3 ;;
esac
echo "packages: ${missing.join(' ')} installed"`
        : 'true',
      ...(root
        ? [
            `U=${shq(serviceUser)}`,
            'if ! id "$U" >/dev/null 2>&1; then useradd --create-home --user-group --shell /bin/bash "$U"; echo "user $U created"; fi',
            'H=$(getent passwd "$U" | cut -d: -f6)',
            'install -d -m 700 -o "$U" -g "$(id -gn "$U")" "$H/.ssh"',
            `PUB=${shq(pub)}`,
            'touch "$H/.ssh/authorized_keys"',
            'grep -qxF "$PUB" "$H/.ssh/authorized_keys" || { echo "$PUB" >> "$H/.ssh/authorized_keys"; echo "panel key added for $U"; }',
            'chown "$U:$(id -gn "$U")" "$H/.ssh/authorized_keys"; chmod 600 "$H/.ssh/authorized_keys"'
          ]
        : []),
      `if command -v loginctl >/dev/null 2>&1; then $SUDO loginctl enable-linger ${shq(serviceUser)} 2>/dev/null || loginctl enable-linger ${shq(serviceUser)} 2>/dev/null || true; fi`,
      `echo "linger=$(loginctl show-user ${shq(serviceUser)} -p Linger --value 2>/dev/null || echo unknown)"`
    ].join('\n')
    const out = kv((await sshExec(n, 'bash -s', { user: r.user, input: script, timeoutMs: 900_000, onLine: l => { if (!/^linger=/.test(l)) step(job, l) } })).stdout)
    if (out.linger === 'no') step(job, `warning: linger is off for ${serviceUser} – the agent stops when nobody is logged in (run "loginctl enable-linger ${serviceUser}" as root)`)
  }
  if (root) {
    updateConfig(c => { const x = c.cloud.nodes.find(y => y.id === n.id); if (x?.remote) x.remote.serviceUser = serviceUser })
    n = getNode(id)
  } else if (r.serviceUser !== serviceUser) {
    updateConfig(c => { const x = c.cloud.nodes.find(y => y.id === n.id); if (x?.remote) x.remote.serviceUser = serviceUser })
    n = getNode(id)
  }

  // 3. as the service user: runtimes, program, token, unit
  const me = root ? kv((await sshExec(n, 'sh -s', { input: DETECT, timeoutMs: 60_000 })).stdout) : login
  const dir = r.dir.startsWith('~/') ? `${me.home}/${r.dir.slice(2)}` : r.dir
  if (!/^\/[A-Za-z0-9._/-]+$/.test(dir)) throw new Error(`unusable node folder ${dir}`)
  const needNode = !nodeVersionOk(me.node)
  const javaMajor = r.java || 25
  const needJava = !(Number(me.java) >= javaMajor)
  const nodeDl = needNode ? await nodeDownload(me.arch!) : null
  const javaDl = needJava ? await javaDownload(javaMajor, me.arch!) : null
  const runtime = [
    'set -e',
    `D=${shq(dir)}`,
    'mkdir -p "$D/program/versions" "$D/runtime" "$D/templates" "$D/services" "$D/secrets" && chmod 700 "$D" "$D/secrets"',
    'fetch () { tmp=$(mktemp -d); curl -fsSL --retry 3 "$1" -o "$tmp/a.tar.gz"; echo "$2  $tmp/a.tar.gz" | sha256sum -c --quiet - || { echo "checksum of $1 does not match" >&2; exit 4; }; rm -rf "$D/runtime/$3.new"; mkdir -p "$D/runtime/$3.new"; tar -xzf "$tmp/a.tar.gz" -C "$D/runtime/$3.new" --strip-components=1; rm -rf "$D/runtime/$3"; mv "$D/runtime/$3.new" "$D/runtime/$3"; rm -rf "$tmp"; }',
    nodeDl ? `fetch ${shq(nodeDl.url)} ${shq(nodeDl.sha256)} node && echo "Node.js ${process.version} installed"` : `echo "Node.js ${me.node} of the system is used"`,
    javaDl ? `fetch ${shq(javaDl.url)} ${shq(javaDl.sha256)} java && echo "Java ${javaMajor} (${javaDl.name}) installed"` : `echo "Java ${me.java} of the system is used"`
  ].join('\n')
  step(job, `Node folder ${dir} (user ${serviceUser})`)
  await sshExec(n, 'bash -s', { input: runtime, timeoutMs: 900_000, onLine: l => step(job, l) })
  const nodeBin = needNode ? `${dir}/runtime/node/bin/node` : me.node_path!
  const javaHome = needJava ? `${dir}/runtime/java` : null

  // agent token (the panel keeps a copy to talk to the agent)
  const tokenFile = agentTokenFile(n.id)
  const token = existsSync(tokenFile) ? readFileSync(tokenFile, 'utf8').trim() : randomBytes(32).toString('base64url')
  updateConfig(c => {
    const x = c.cloud.nodes.find(y => y.id === n.id)
    if (x?.remote) { x.remote.dir = dir; x.remote.nodeBin = nodeBin; x.remote.javaHome = javaHome; x.servicesDir = `${dir}/services` }
  })
  n = getNode(id)
  await syncProgram(n, job)
  await writeAgentFiles(n, { token, nodeBin, javaHome, fresh: true })
  writeFileSync(tokenFile, token + '\n', { mode: 0o600 })
  chmodSync(tokenFile, 0o600)
  forgetAgentToken(n.id)
  await restartAgentUnit(n, job)

  // 4. connect
  updateConfig(c => {
    const x = c.cloud.nodes.find(y => y.id === n.id)
    if (x?.remote) { x.remote.installedAt = x.remote.installedAt || new Date().toISOString(); x.remote.build = buildInfo().id; if (fp) x.remote.hostKey = fp }
  })
  n = getNode(id)
  await waitOnline(n, job)
  await pushNodeConfig(n, true)
  const c = await agentRequest<{ removed: string[] }>(n, 'POST', '/agent/cleanup', {}).catch(() => ({ removed: [] }))
  if (c.removed.length) step(job, `removed leftovers on the node: ${c.removed.join(', ')}`)
  const h = nodeLinkInfo(n)?.host
  step(job, `node ${n.id} is ready${h ? ` – ${h.cpus} CPUs, ${h.memTotalMb} MB RAM, ${h.diskFreeMb ?? '?'} MB free` : ''}`)
}

/** This program version (panel/bin, panel/.output, dist/ with the bridge jars, build.json) into <dir>/program. */
async function syncProgram (n: NodeEntry, job: Job): Promise<string> {
  const vid = buildInfo().id.replace(/[^A-Za-z0-9._-]/g, '_')
  const dir = n.remote!.dir
  if (!existsSync(join(PROGRAM_DIR, 'panel', '.output', 'server', 'index.mjs'))) throw new Error(`${PROGRAM_DIR}/panel/.output is missing – this craftdeck is not built`)
  const parts = ['panel/bin', 'panel/.output', 'panel/package.json', 'dist', 'build.json'].filter(p => existsSync(join(PROGRAM_DIR, p)))
  const t = Date.now()
  await rsyncPaths(n, PROGRAM_DIR, parts, `${dir}/program/versions/${vid}`).catch((e) => { throw new Error(`copying the program failed: ${e.message}`) })
  // current → this version; keep the previous one, older ones go
  await sshExec(n, `set -e; cd ${dir}/program && ln -sfn versions/${vid} current.new && mv -T current.new current && for v in $(ls -1t versions | tail -n +3); do [ "$v" != ${shq(vid)} ] && rm -rf "versions/$v"; done; true`)
  step(job, `craftdeck ${buildInfo().id} copied to the node (${((Date.now() - t) / 1000).toFixed(1)} s)`)
  return vid
}

/** agent-token, config.json (only when there is none – the panel fills it), systemd user unit. */
async function writeAgentFiles (n: NodeEntry, o: { token?: string; nodeBin: string; javaHome: string | null; fresh: boolean }): Promise<void> {
  const r = n.remote!
  const dir = r.dir
  const unit = [
    '[Unit]',
    `Description=craftdeck node agent (${n.id}) – controlled by the craftdeck panel`,
    'After=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    'Environment=CRAFTDECK_ROLE=agent',
    `Environment=CRAFTDECK_HOME=${dir}`,
    `Environment=CRAFTDECK_PORT=${r.agentPort}`,
    'Environment=CRAFTDECK_BIND=127.0.0.1',
    ...(o.javaHome ? [`Environment=CRAFTDECK_JAVA_HOME=${o.javaHome}`, `Environment=PATH=${o.javaHome}/bin:${dirname(o.nodeBin)}:/usr/local/bin:/usr/bin:/bin`] : [`Environment=PATH=${dirname(o.nodeBin)}:/usr/local/bin:/usr/bin:/bin`]),
    `ExecStart=${o.nodeBin} ${dir}/program/current/panel/bin/server.mjs`,
    'Restart=always',
    'RestartSec=5',
    // the services run in their own scopes (systemd-run) – a restart of the agent leaves them alone
    'KillMode=process',
    '',
    '[Install]',
    'WantedBy=default.target',
    ''
  ].join('\n')
  const config = JSON.stringify({
    version: 1,
    panel: { port: r.agentPort, bind: ['127.0.0.1'], allowlist: ['127.0.0.0/8', '::1/128'], allowedHosts: [], language: 'en' },
    setup: { done: true },
    updates: { channel: 'off', branch: 'main', intervalMinutes: 0, autoInstall: false, window: '04:00-05:00', prerelease: false, keep: 2 },
    cloud: { nodes: [{ id: n.id, name: n.name, address: n.address, ramBudgetMb: n.ramBudgetMb, portRange: n.portRange, rconPortRange: n.rconPortRange, maxServices: n.maxServices, servicesDir: `${dir}/services`, tmuxPrefix: n.tmuxPrefix || 'cd' }], groups: [], tasks: [], maintenance: false },
    servers: [],
    agent: { sdkApi: `http://127.0.0.1:${r.sdkPort}` }
  }, null, 2)
  const script = [
    'set -e',
    `D=${shq(dir)}`,
    'umask 077',
    ...(o.token ? [`printf '%s\\n' ${shq(o.token)} > "$D/agent-token"`, 'chmod 600 "$D/agent-token"'] : []),
    `[ -f "$D/config.json" ] || printf '%s\\n' ${shq(config)} > "$D/config.json"`,
    'mkdir -p "$HOME/.config/systemd/user"',
    `printf '%s' ${shq(unit)} > "$HOME/.config/systemd/user/${unitName(n)}"`
  ].join('\n')
  await sshExec(n, 'bash -s', { input: script })
}

async function restartAgentUnit (n: NodeEntry, job: Job): Promise<void> {
  const u = unitName(n)
  await sshExec(n, `export XDG_RUNTIME_DIR=\${XDG_RUNTIME_DIR:-/run/user/$(id -u)}; systemctl --user daemon-reload && systemctl --user enable ${u} >/dev/null 2>&1; systemctl --user restart ${u}`)
  step(job, `agent (${u}) started`)
}

async function waitOnline (n: NodeEntry, job: Job): Promise<void> {
  markAgentUpdated(n.id)
  reconnectNode(n.id)
  for (let i = 0; i < 40; i++) {
    await sleep(1500)
    await refreshNode(n)
    if (nodeOnline(n.id)) { step(job, `connected (${nodeLinkInfo(n)?.latencyMs ?? '?'} ms)`); return }
  }
  const info = nodeLinkInfo(n)
  let logs = ''
  try { logs = (await sshExec(n, `export XDG_RUNTIME_DIR=\${XDG_RUNTIME_DIR:-/run/user/$(id -u)}; journalctl --user -u ${unitName(n)} -n 8 --no-pager 2>/dev/null || true`)).stdout.trim() } catch {}
  throw new Error(`the agent does not answer (${info?.error || info?.status || 'no connection'})${logs ? ` – agent log: ${logs.split('\n').slice(-4).join(' | ')}` : ''}`)
}

/** The panel runs another version than the agent: the node gets this one (services keep running). */
export async function updateAgent (n: NodeEntry, job: Job): Promise<void> {
  const from = nodeLinkInfo(n)?.agentBuild
  step(job, `node ${n.id}: agent ${from || '?'} → ${buildInfo().id}`)
  await syncProgram(n, job)
  if (n.remote!.nodeBin) await writeAgentFiles(n, { nodeBin: n.remote!.nodeBin, javaHome: n.remote!.javaHome ?? null, fresh: false })
  await restartAgentUnit(n, job)
  updateConfig(c => { const x = c.cloud.nodes.find(y => y.id === n.id); if (x?.remote) x.remote.build = buildInfo().id })
  await waitOnline(getNode(n.id), job)
}

/** Stops and removes the agent's unit on the node. Its folder (services, templates, cache) stays. */
export async function uninstallNode (n: NodeEntry, job: Job): Promise<void> {
  const u = unitName(n)
  disconnectNode(n.id)
  await sshExec(n, `export XDG_RUNTIME_DIR=\${XDG_RUNTIME_DIR:-/run/user/$(id -u)}; systemctl --user disable --now ${u} 2>/dev/null; rm -f "$HOME/.config/systemd/user/${u}"; systemctl --user daemon-reload; true`)
  step(job, `agent stopped and removed on ${n.remote!.host}; its folder ${n.remote!.dir} is still there`)
}
