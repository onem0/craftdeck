// Nodes: the machine of the panel ("local") and remote machines that run services through a craftdeck node agent.
// A remote node runs this same program with CRAFTDECK_ROLE=agent (see agent.ts): it keeps the folders and processes
// of its services, the panel keeps the decisions (cloud manager, SDK, permissions, proxy) – docs/nodes.md.

/** This process is a node agent on a remote machine (not a panel). */
export const IS_AGENT = process.env.CRAFTDECK_ROLE === 'agent'

export const NODE_ID = /^[a-z][a-z0-9-]{0,23}$/

/** The node of the panel's own machine (on an agent: the agent's own node). */
export function localNode (): NodeEntry {
  const nodes = cloud().nodes
  return nodes.find(n => !n.remote) || nodes[0]!
}

export function nodeOfServer (s: ServerEntry): NodeEntry | undefined {
  return cloud().nodes.find(n => n.id === (s.node || 'local'))
}

/** The remote node a server runs on – null for servers of this machine (and always on an agent). */
export function remoteNodeOf (s: ServerEntry): NodeEntry | null {
  if (IS_AGENT || !s.node || s.node === 'local') return null
  const n = cloud().nodes.find(x => x.id === s.node)
  return n?.remote ? n : null
}

export function isRemote (s: ServerEntry): boolean {
  return remoteNodeOf(s) !== null
}

/** For code that works on the folder of a server: refuses servers whose folder is on another machine. */
export function localDir (s: ServerEntry, what = 'this'): string {
  const n = remoteNodeOf(s)
  if (n) throw createError({ statusCode: 409, statusMessage: `${s.id} runs on node ${n.id} – ${what} is not available for services on other machines` })
  return s.dir
}

const PRIVATE_NETS = ['127.0.0.0/8', '::1/128', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', 'fc00::/7']

/**
 * RCON listens on server-ip (Minecraft has no address of its own for it). On a remote node it is only switched on when
 * the services bind to a loopback or private address (e.g. a Tailscale/WireGuard IP) – never on a public one; the
 * agent then reads command output from the log instead.
 */
export function rconAllowedOn (n: NodeEntry): boolean {
  const a = serviceBindAddress(n)
  return !!a && PRIVATE_NETS.some(c => ipInCidr(a, c))
}

/** server-ip of a service behind the proxy on a node. */
export function serviceBindAddress (n: NodeEntry): string {
  if (n.bindAddress !== undefined) return n.bindAddress
  return n.address === '127.0.0.1' ? '127.0.0.1' : ''
}
