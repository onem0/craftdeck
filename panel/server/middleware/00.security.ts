// Runs for every request: IP allowlist, Host check, authentication, CSRF.
import { getRequestIP } from 'h3'

const PUBLIC_API = new Set(['/api/v1/auth/status', '/api/v1/auth/login', '/api/v1/auth/logout'])
const CSRF_EXEMPT = [/^\/api\/v1\/auth\/status$/, /^\/api\/v1\/events$/, /^\/api\/v1\/servers\/[\w-]+\/console\/stream$/, /^\/api\/v1\/servers\/[\w-]+\/download$/,
  /^\/api\/v1\/cloud\/templates\/[\w.-]+\/[\w.-]+\/download$/, /^\/api\/v1\/backups\/download$/]

export default defineEventHandler((event) => {
  // a node agent (remote machine): only the panel, through its SSH tunnel to 127.0.0.1, with the agent token
  if (IS_AGENT) {
    const ip = normaliseIp(event.node.req.socket.remoteAddress || '')
    if (ip !== '127.0.0.1' && ip !== '::1') throw createError({ statusCode: 403, statusMessage: 'Forbidden' })
    const auth = getHeader(event, 'authorization')
    if (!auth?.startsWith('Bearer ') || !safeEqual(auth.slice(7).trim(), agentToken())) throw createError({ statusCode: 401, statusMessage: 'Agent token required' })
    if (!event.path.startsWith('/api/')) throw createError({ statusCode: 404, statusMessage: 'Not found' })
    event.context.craftdeck = { source: 'node', ip: 'panel' }
    return
  }
  // the services of a remote node, through the node's SSH tunnel: the SDK and nothing else
  const tunnelNode = (event.node.req as any).craftdeckNode as string | undefined
  if (tunnelNode) {
    const path = event.path.split('?')[0]!
    const auth = getHeader(event, 'authorization')
    if (!path.startsWith('/api/v1/sdk/') || !auth?.startsWith('Bearer ')) throw createError({ statusCode: 403, statusMessage: `Only the SDK is reachable from node ${tunnelNode}` })
    const service = serviceForToken(auth.slice(7).trim())
    if (!service) throw createError({ statusCode: 401, statusMessage: 'Invalid service token' })
    if (getConfig().servers.find(s => s.id === service)?.node !== tunnelNode) throw createError({ statusCode: 403, statusMessage: `${service} does not run on node ${tunnelNode}` })
    event.context.craftdeck = { source: 'service', ip: `node:${tunnelNode}` }
    event.context.craftdeckService = service
    touch(service)
    return
  }
  const ip = normaliseIp(getRequestIP(event) || event.node.req.socket.remoteAddress || '')
  if (!ipAllowed(ip)) {
    throw createError({ statusCode: 403, statusMessage: 'Forbidden (address not allowed)' })
  }
  if (!hostAllowed(getHeader(event, 'host'))) {
    throw createError({ statusCode: 421, statusMessage: 'Unknown host – add it to allowedHosts in the panel settings' })
  }
  // security headers for everything we serve
  setHeaders(event, {
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin'
  })

  const path = event.path.split('?')[0]!
  const isApi = path.startsWith('/api/')
  const cfg = getConfig()
  const auth = getHeader(event, 'authorization')
  const bearer = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : undefined

  if (path === '/mcp' || path.startsWith('/mcp/')) {
    // MCP server: only MCP tokens, each with its own permissions (never the API token, never a browser session)
    if (!cfg.mcp.enabled) throw createError({ statusCode: 404, statusMessage: 'The MCP server is switched off (panel: MCP)' })
    const token = bearer ? authenticateMcp(bearer, ip) : null
    if (!token) {
      setHeader(event, 'www-authenticate', 'Bearer realm="craftdeck"')
      throw createError({ statusCode: 401, statusMessage: 'MCP token missing, unknown, disabled or expired' })
    }
    event.context.craftdeck = { source: 'mcp', ip }
    event.context.craftdeckMcp = token
    return
  }

  if (bearer && path.startsWith('/api/v1/sdk/') && !safeEqual(bearer, readToken())) {
    // services (bridge plugins) authenticate with their own token and may only use the SDK routes
    const service = serviceForToken(bearer)
    if (!service) throw createError({ statusCode: 401, statusMessage: 'Invalid service token' })
    event.context.craftdeck = { source: 'service', ip }
    event.context.craftdeckService = service
    touch(service)
    return
  }
  if (bearer) {
    if (!safeEqual(bearer, readToken())) throw createError({ statusCode: 401, statusMessage: 'Invalid API token' })
    const client = getHeader(event, 'x-craftdeck-client')
    event.context.craftdeck = { source: client === 'cli' || client === 'ingame' || client === 'mcp' ? client : 'api', ip }
    return
  }

  event.context.craftdeck = { source: 'ui', ip }
  ensureCsrfCookie(event)
  if (!isApi) return // static app files are public (the app itself asks for login)

  // Origin must match the Host (browsers always send Origin on cross-site requests)
  const origin = getHeader(event, 'origin')
  if (origin) {
    try {
      if (new URL(origin).host !== getHeader(event, 'host')) throw new Error('mismatch')
    } catch {
      throw createError({ statusCode: 403, statusMessage: 'Cross-origin request rejected' })
    }
  }
  // Every browser API request needs the CSRF header (also GET – some GET routes query the servers).
  // Exceptions: read-only endpoints that are opened by EventSource/links and cannot send headers.
  if (!CSRF_EXEMPT.some(r => r.test(path))) {
    const header = getHeader(event, 'x-craftdeck-csrf') || ''
    const cookie = getCookie(event, CSRF_COOKIE) || ''
    if (!cookie || !header || !safeEqual(header, cookie)) {
      throw createError({ statusCode: 403, statusMessage: 'CSRF check failed – reload the page' })
    }
  }
  if (cfg.panel.auth.enabled && !PUBLIC_API.has(path)) {
    if (!sessionValid(getCookie(event, SESSION_COOKIE))) throw createError({ statusCode: 401, statusMessage: 'Login required' })
  }
})
