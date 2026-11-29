// First-run setup of a network (see server/utils/bootstrap.ts).
export function registerSetupRoutes (): void {
  route('GET', '/setup', 'Setup state: done, EULA accepted, proxy (port, addresses), lobby, what is still missing', () => setupStatus())

  route('POST', '/setup/proxy', 'Create and start the default proxy (body: port, default 25565 or the next free one) – only when there is no proxy (job)', async (event) => {
    const b = await body<{ port?: number }>(event).catch(() => ({} as { port?: number }))
    return createDefaultProxy({ port: b?.port ? Number(b.port) : undefined }, actorOf(event))
  })

  route('POST', '/setup', 'Finish the setup (body: eula: true, proxyPort, lobbyMemory, createProxy) – creates what is missing: default proxy, lobby group/template/task (job)', async (event) => {
    const b = await body<SetupInput>(event)
    return completeSetup({ eula: b.eula === true, proxyPort: b.proxyPort ? Number(b.proxyPort) : undefined, lobbyMemory: b.lobbyMemory, createProxy: b.createProxy }, actorOf(event))
  })
}
