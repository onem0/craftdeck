// Proxy features of the core (settings live in the bridge module, see docs/proxy.md).
export function registerProxyRoutes (): void {
  route('GET', '/proxy/placeholders', 'Placeholders for server list, tab list and maintenance texts: built-in ones and the ones plugins report', () => ({
    builtin: ['online', 'max', 'version', 'proxy', 'services', 'date', 'time', 'player', 'server', 'group', 'ping', 'group_online'],
    network: networkPlaceholders()
  }))

  route('GET', '/proxy/icons', 'Server list icons (id, name, bytes, created, used by the stored settings, data = base64 PNG); icons nothing uses are removed after a day', () => {
    pruneIcons()
    return listIcons()
  })

  route('PUT', '/proxy/icons', 'Upload a server list icon: raw body, a 64×64 PNG of at most 20 KB (the panel scales other images before); query name – returns its id for motd.icons, motd.variants[].icon and maintenance.icon', async (event) => {
    const png = await readLimited(event, ICON_MAX_BYTES)
    const r = addIcon(png, getQuery(event).name)
    pruneIcons()
    audit(actorOf(event), 'proxy.icon.upload', r.id, { name: r.name, bytes: r.bytes, existed: r.existed })
    return r
  })

  route('PUT', '/proxy/icons/:id', 'Rename a server list icon (body: name)', async (event, p) => {
    const name = renameIcon(p.id!, (await body<{ name?: string }>(event)).name)
    audit(actorOf(event), 'proxy.icon.rename', p.id!, { name })
    return { ok: true, name }
  })

  route('DELETE', '/proxy/icons/:id', 'Delete a server list icon (refused while a stored setting uses it)', (event, p) => {
    deleteIcon(p.id!)
    audit(actorOf(event), 'proxy.icon.delete', p.id!)
    return { ok: true }
  })
}
