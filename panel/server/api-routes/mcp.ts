// MCP server settings and tokens (docs/mcp.md). The MCP endpoint itself is /mcp (server/routes/mcp.ts).

function tokenView (t: McpToken) {
  return { ...t, expired: isExpired(t), tools: toolsFor(t).map(x => x.name) }
}

export function registerMcpRoutes (): void {
  route('GET', '/mcp', 'MCP server: on/off, endpoint URLs, the permission catalogue (with tools and limits), tokens (without secrets), known targets', () => {
    const c = getConfig()
    const hosts = [...resolveBind(c.panel.bind), ...c.panel.allowedHosts]
    return {
      enabled: c.mcp.enabled,
      endpoints: [...new Set(hosts)].map(h => `http://${h.includes(':') ? `[${h}]` : h}:${c.panel.port}/mcp`),
      catalog: {
        groups: MCP_GROUPS,
        permissions: MCP_PERMISSIONS.map(p => ({ ...p, tools: MCP_TOOLS.filter(t => t.perm === p.id).map(t => ({ name: t.name, title: t.title })) }))
      },
      tokens: listMcpTokens().map(tokenView),
      targets: {
        servers: c.servers.map(s => s.id),
        tasks: c.cloud.tasks.map(t => t.name),
        groups: c.cloud.groups.map(g => g.name),
        // the same list as on the Modules page: sections with their settings, actions – the token editor ticks them
        modules: listModules().map((m) => {
          const en = (x: unknown) => (x && typeof x === 'object' ? (x as Record<string, string>).en ?? Object.values(x as Record<string, string>)[0] : x) as string | undefined
          let sections: { id: string; label: string; fields: { key: string; label: string; description?: string; type: string }[] }[] = []
          let actions: { id: string; label: string }[] = m.actions.map(a => ({ id: a, label: a }))
          try {
            const d = getModule(m.id)
            sections = d.schema.sections.map(s => ({ id: s.id, label: en(s.label) || s.id, fields: s.fields.map(f => ({ key: f.key, label: en(f.label) || f.key, description: en(f.description), type: f.type })) }))
            actions = d.actions.map(a => ({ id: a.id, label: a.label || a.id }))
          } catch {}
          return { id: m.id, name: m.name, online: m.online.length > 0, sections, actions, settings: sections.flatMap(s => s.fields.map(f => f.key)) }
        }),
        rules: listRules().map(r => ({ id: r.id, name: r.name })),
        plans: getConfig().backups.plans.map(p => ({ id: p.id, name: p.name }))
      }
    }
  })

  route('PUT', '/mcp', 'Switch the MCP server on or off (body: enabled)', async (event) => {
    const b = await body<{ enabled?: boolean }>(event)
    if (typeof b.enabled !== 'boolean') throw createError({ statusCode: 400, statusMessage: 'enabled: true|false' })
    updateConfig((c) => { c.mcp = { ...c.mcp, enabled: b.enabled! } })
    audit(actorOf(event), 'mcp.settings', null, { enabled: b.enabled })
    return { enabled: b.enabled }
  })

  route('POST', '/mcp/tokens', 'Create an MCP token (body: name, permissions {id: {targets?, limits?}}, expires?, enabled?) – the token is returned once', async (event) => {
    const b = await body(event)
    const r = createMcpToken(b)
    audit(actorOf(event), 'mcp.token.create', r.token.name, { id: r.token.id, permissions: r.token.permissions, expires: r.token.expires })
    return { ...tokenView(r.token), secret: r.secret }
  })

  route('PUT', '/mcp/tokens/:id', 'Change an MCP token (body: name, permissions, expires, enabled) – applies to its next request', async (event, p) => {
    const b = await body(event)
    const t = updateMcpToken(p.id!, b)
    audit(actorOf(event), 'mcp.token.update', t.name, { id: t.id, changed: Object.keys(b), permissions: b.permissions !== undefined ? t.permissions : undefined, enabled: t.enabled, expires: t.expires })
    return tokenView(t)
  })

  route('POST', '/mcp/tokens/:id/regenerate', 'New secret for an MCP token (same permissions; the old one stops working) – returned once', (event, p) => {
    const r = regenerateMcpToken(p.id!)
    audit(actorOf(event), 'mcp.token.regenerate', r.token.name, { id: r.token.id })
    return { ...tokenView(r.token), secret: r.secret }
  })

  route('DELETE', '/mcp/tokens/:id', 'Delete an MCP token (it stops working at once)', (event, p) => {
    const t = deleteMcpToken(p.id!)
    audit(actorOf(event), 'mcp.token.delete', t.name, { id: t.id })
    return { ok: true }
  })
}
