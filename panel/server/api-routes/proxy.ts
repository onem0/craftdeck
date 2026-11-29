// Proxy features of the core (settings live in the bridge module, see docs/proxy.md).
export function registerProxyRoutes (): void {
  route('GET', '/proxy/placeholders', 'Placeholders for server list, tab list and maintenance texts: built-in ones and the ones plugins report', () => ({
    builtin: ['online', 'max', 'version', 'proxy', 'services', 'date', 'time', 'player', 'server', 'group', 'ping', 'group_online'],
    network: networkPlaceholders()
  }))
}
