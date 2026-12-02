#!/usr/bin/env node
// craftdeck panel launcher: mounts the Nitro handler on several bind addresses (e.g. loopback, LAN, Tailscale).
// Bind entries may be IPs or interface names; interfaces that are not up yet are retried every 15 s, and a
// changed address (DHCP) is picked up. Connections from addresses outside the allowlist are dropped on the socket.
import { createServer } from 'node:http'
import { networkInterfaces } from 'node:os'
import { isIP } from 'node:net'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'

const here = dirname(fileURLToPath(import.meta.url)) // real path (symlinks like <root>/current are resolved)
// the program version folder (panel/, dist/, build.json) – the panel finds its bridge jars and build info there
process.env.CRAFTDECK_PROGRAM_DIR = join(here, '..', '..')
const home = process.env.CRAFTDECK_HOME || join(homedir(), '.craftdeck')
const cfgFile = join(home, 'config.json')
const cfg = existsSync(cfgFile) ? JSON.parse(readFileSync(cfgFile, 'utf8')) : {}
const port = Number(process.env.CRAFTDECK_PORT || cfg.panel?.port || 8420)
const bindEntries = (process.env.CRAFTDECK_BIND ? process.env.CRAFTDECK_BIND.split(',') : cfg.panel?.bind) || ['127.0.0.1']

const { listener } = await import(join(here, '..', '.output', 'server', 'index.mjs'))

function resolveEntry (e) {
  if (isIP(e)) return [e]
  return (networkInterfaces()[e] || []).filter(a => a.family === 'IPv4').map(a => a.address)
}

const servers = new Map() // address -> http.Server
function sync () {
  const wanted = new Set(bindEntries.flatMap(resolveEntry))
  for (const [addr, srv] of servers) {
    if (!wanted.has(addr)) { srv.close(); servers.delete(addr); console.log(`[craftdeck] stopped listening on ${addr}:${port}`) }
  }
  for (const addr of wanted) {
    if (servers.has(addr)) continue
    const srv = createServer(listener)
    srv.headersTimeout = 20000
    srv.requestTimeout = 0 // SSE console streams stay open
    // a node agent: connections of the panel to web ports of its services (server/utils/web.ts)
    srv.on('connect', (req, socket, head) => { const h = globalThis.__craftdeckConnect; if (h) h(req, socket, head); else socket.destroy() })
    srv.on('error', (err) => { console.error(`[craftdeck] ${addr}:${port}: ${err.code || err.message}`); servers.delete(addr) })
    srv.listen(port, addr, () => console.log(`[craftdeck] listening on http://${addr.includes(':') ? `[${addr}]` : addr}:${port}`))
    servers.set(addr, srv)
  }
  const missing = bindEntries.filter(e => !resolveEntry(e).length)
  if (missing.length) console.log(`[craftdeck] waiting for: ${missing.join(', ')}`)
}
sync()
setInterval(sync, 15000).unref()
const shutdown = () => { for (const s of servers.values()) s.close(); process.exit(0) }
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
// keep the process alive even if nothing could be bound yet
setInterval(() => {}, 1 << 30)
