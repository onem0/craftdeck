// MCP server (Model Context Protocol, docs/mcp.md): Streamable HTTP transport at /mcp, stateless, JSON responses.
// The token (Authorization: Bearer cdm_…) is checked by the security middleware; this file speaks JSON-RPC:
// initialize, ping, tools/list (only the tools the token may use), tools/call.
import type { H3Event } from 'h3'

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const MAX_BODY = 1024 * 1024

interface RpcMessage { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: unknown }
type RpcResponse = { jsonrpc: '2.0'; id: string | number | null; result?: unknown; error?: { code: number; message: string; data?: unknown } }

const ok = (id: RpcResponse['id'], result: unknown): RpcResponse => ({ jsonrpc: '2.0', id, result })
const fail = (id: RpcResponse['id'], code: number, message: string): RpcResponse => ({ jsonrpc: '2.0', id, error: { code, message } })

function selfUrl (): string {
  return `http://127.0.0.1:${getConfig().panel.port}/api/v1`
}

function mcpActor (token: McpToken, ip: string): Actor {
  return { source: 'mcp', actor: `mcp:${token.name}`, ip }
}

/** The tools/list entry of a tool. */
function describe (t: McpTool) {
  return {
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.input,
    annotations: { title: t.title, readOnlyHint: !!t.readOnly, destructiveHint: !t.readOnly && !!t.destructive, idempotentHint: !!t.idempotent, openWorldHint: false }
  }
}

function instructions (token: McpToken): string {
  return [
    'craftdeck manages a Minecraft network: servers and services (Paper, Velocity …), players, worlds, plugins (modules), automation and LuckPerms permissions.',
    `This connection uses the MCP token "${token.name}". It can only use the tools listed – each one is a separate permission, some limited to certain servers, tasks or command patterns.`,
    'Call get_my_permissions first: it lists the servers and limits of this token. Server ids look like "main" or "lobby-1"; tasks like "Lobby".',
    'Changes are recorded in the audit log of the panel. Long actions (start/stop/restart) return a job; if it is still running, ask get_job later.'
  ].join('\n')
}

async function callTool (event: H3Event, token: McpToken, params: Record<string, unknown>): Promise<{ result?: unknown; error?: { code: number; message: string } }> {
  const name = typeof params.name === 'string' ? params.name : ''
  const ip = (event.context.craftdeck as { ip?: string } | undefined)?.ip || ''
  const actor = mcpActor(token, ip)
  const tool = MCP_TOOLS.find(t => t.name === name)
  if (!tool || !toolAvailable(tool, token)) {
    if (tool) audit(actor, 'mcp.denied', name, { tool: name }, false, `tool not granted (needs ${tool.perm})`)
    return { error: { code: -32602, message: `Unknown tool: ${name}` } }
  }
  const args = (params.arguments ?? {}) as Record<string, any>
  const text = (v: unknown, isError = false) => ({ result: { content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }], isError } })
  const invalid = checkArgs(tool.input, args)
  if (invalid) return text(`Invalid arguments: ${invalid}`, true)
  const grant = token.permissions[tool.perm] || {}
  const def = mcpPermission(tool.perm)
  const ctx: ToolCtx = {
    token, grant, def, actor,
    limits: (call) => {
      if (!def) return
      const why = limitsViolation(def, grant, call)
      if (why) ctx.allow(false, why)
    },
    allow: (allowed, what) => {
      if (allowed) return
      audit(actor, 'mcp.denied', name, { tool: name, args }, false, `not allowed for this token: ${what}`)
      throw new McpToolError(`Not allowed for this token: ${what}`, true)
    },
    server: (id) => {
      const s = getConfig().servers.find(x => x.id === id)
      if (!s) throw new McpToolError(`Unknown server: ${String(id)}`)
      ctx.allow(serverAllowed(grant.targets, scopedServer(s)), `server ${s.id}`)
      return s
    },
    api: async (method, path, body, query) => {
      // every argument in a path is encoded and checked; "." / ".." would still be resolved by the URL parser
      if (path.split('/').some(seg => seg === '.' || seg === '..')) throw new McpToolError('invalid name')
      const qs = query ? new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])).toString() : ''
      const res = await fetch(selfUrl() + path + (qs ? '?' + qs : ''), {
        method,
        headers: {
          authorization: 'Bearer ' + readToken(),
          'x-craftdeck-client': 'mcp',
          'x-craftdeck-actor': actor.actor,
          ...(method === 'GET' ? {} : { 'content-type': 'application/json' })
        },
        body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
        signal: AbortSignal.timeout(120_000)
      })
      const raw = await res.text()
      let data: any = raw
      try { data = JSON.parse(raw) } catch {}
      if (!res.ok) throw new McpToolError(String((data && typeof data === 'object' ? data.statusMessage || data.message : data) || `HTTP ${res.status}`).slice(0, 500))
      return data
    },
    job: j => followJob(token.id, j)
  }
  try {
    return text((await tool.run(args, ctx)) ?? { ok: true })
  } catch (e: any) {
    const msg = e instanceof McpToolError ? e.message : (e?.statusMessage || e?.message || String(e))
    if (!(e instanceof McpToolError)) console.error('[craftdeck] mcp tool', name, e)
    return text(String(msg).slice(0, 1000), true)
  }
}

async function handleMessage (event: H3Event, token: McpToken, m: RpcMessage): Promise<RpcResponse | null> {
  const hasId = m && typeof m === 'object' && 'id' in m && (typeof m.id === 'string' || typeof m.id === 'number')
  const id = hasId ? m.id as string | number : null
  if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0') return fail(id, -32600, 'Invalid Request')
  if (typeof m.method !== 'string') return null // a response from the client (we never send requests) – ignored
  if (!hasId) return null // notifications (initialized, cancelled …) need no answer
  const params = (m.params && typeof m.params === 'object' ? m.params : {}) as Record<string, unknown>
  switch (m.method) {
    case 'initialize': {
      const wanted = String(params.protocolVersion || '')
      return ok(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(wanted) ? wanted : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'craftdeck', title: 'craftdeck', version: PANEL_VERSION },
        instructions: instructions(token)
      })
    }
    case 'ping': return ok(id, {})
    case 'tools/list': return ok(id, { tools: toolsFor(token).map(describe) })
    case 'tools/call': {
      const r = await callTool(event, token, params)
      return r.error ? fail(id, r.error.code, r.error.message) : ok(id, r.result)
    }
    case 'resources/list': return ok(id, { resources: [] })
    case 'resources/templates/list': return ok(id, { resourceTemplates: [] })
    case 'prompts/list': return ok(id, { prompts: [] })
    default: return fail(id, -32601, `Method not found: ${m.method}`)
  }
}

/** POST /mcp: one JSON-RPC message (or a batch); GET/DELETE: no server stream and no sessions (405). */
export async function handleMcp (event: H3Event): Promise<unknown> {
  const token = event.context.craftdeckMcp as McpToken
  if (event.method !== 'POST') {
    setResponseStatus(event, 405)
    setHeader(event, 'allow', 'POST')
    return { error: 'This MCP server answers POST requests only (stateless Streamable HTTP, no server stream)' }
  }
  const version = getHeader(event, 'mcp-protocol-version')
  if (version && !PROTOCOL_VERSIONS.includes(version)) {
    setResponseStatus(event, 400)
    return fail(null, -32600, `Unsupported MCP-Protocol-Version ${version.slice(0, 20)} (supported: ${PROTOCOL_VERSIONS.join(', ')})`)
  }
  if (Number(getHeader(event, 'content-length') || 0) > MAX_BODY) {
    setResponseStatus(event, 413)
    return fail(null, -32600, 'Request too large')
  }
  const raw = (await readRawBody(event, 'utf8')) || ''
  if (raw.length > MAX_BODY) {
    setResponseStatus(event, 413)
    return fail(null, -32600, 'Request too large')
  }
  let msg: unknown
  try { msg = JSON.parse(raw) } catch {
    setResponseStatus(event, 400)
    return fail(null, -32700, 'Parse error')
  }
  const batch = Array.isArray(msg)
  const list = (batch ? msg : [msg]) as RpcMessage[]
  if (!list.length || list.length > 20) {
    setResponseStatus(event, 400)
    return fail(null, -32600, 'Invalid Request')
  }
  const out: RpcResponse[] = []
  for (const m of list) {
    const r = await handleMessage(event, token, m)
    if (r) out.push(r)
  }
  if (!out.length) return sendNoContent(event, 202)
  setHeader(event, 'content-type', 'application/json')
  setHeader(event, 'cache-control', 'no-store')
  return batch ? out : out[0]
}
