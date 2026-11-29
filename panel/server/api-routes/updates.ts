// Updates of craftdeck itself and of the bridge plugins in the services (see docs/updates.md).
export function registerUpdateRoutes (): void {
  route('GET', '/system/version', 'Running craftdeck version (id, commit) and whether its startup went through – used as health check', () => systemVersion())

  route('GET', '/updates', 'Update status: installed version, channel, available update (notes / commits), installed versions, bridges', () => updateStatus())

  route('POST', '/updates/check', 'Check the update channel now', async (event) => {
    await checkForUpdate(actorOf(event))
    return updateStatus()
  })

  route('POST', '/updates/apply', 'Install and switch to the available update (or body: version – a release tag, a commit or an installed id); restarts only the panel service (job)', async (event) => {
    const b = await body<{ version?: string }>(event).catch(() => ({} as { version?: string }))
    const v = b?.version ? String(b.version).slice(0, 80) : undefined
    return applyUpdate(actorOf(event), v)
  })

  route('POST', '/updates/rollback', 'Switch back to the previous (or body: version) installed version and restart the panel service (job)', async (event) => {
    const b = await body<{ version?: string }>(event).catch(() => ({} as { version?: string }))
    return rollbackUpdate(actorOf(event), b?.version ? String(b.version).slice(0, 80) : undefined)
  })

  route('POST', '/updates/skip', 'Do not offer this update (body: version, default the available one)', async (event) => {
    const b = await body<{ version?: string }>(event).catch(() => ({} as { version?: string }))
    return { skipped: skipUpdate(actorOf(event), b?.version) }
  })

  route('PUT', '/updates/settings', 'Update settings (body: channel, repo, repoUrl, apiBase, sourceDir, branch, intervalMinutes, autoInstall, window, prerelease, keep, skip)', async (event) => {
    const c = validateUpdateSettings(await body(event))
    updateConfig(x => { x.updates = c })
    audit(actorOf(event), 'update.settings', null, { channel: c.channel, branch: c.branch, autoInstall: c.autoInstall })
    return c
  })

  route('GET', '/updates/bridges', 'Bridge plugin of every service compared with the one this craftdeck version ships', () => bridgeStates())

  route('POST', '/updates/bridges/:id', 'Update the bridge of a service (body: mode now|on-restart|cancel, warnSeconds) – "now" restarts it with the usual warning (job)', async (event, p) => {
    const b = await body<{ mode: string; warnSeconds?: number }>(event)
    const s = getServer(p.id!)
    if (b.mode === 'on-restart' || b.mode === 'cancel') {
      setBridgeOnRestart(s.id, b.mode === 'on-restart')
      audit(actorOf(event), 'bridge.update', s.id, { mode: b.mode })
      return bridgeState(getServer(s.id))
    }
    if (b.mode !== 'now') throw createError({ statusCode: 400, statusMessage: 'mode: now|on-restart|cancel' })
    return startJob('bridge.update', s.id, actorOf(event), job => updateBridgeNow(s, job, b.warnSeconds !== undefined ? Number(b.warnSeconds) : undefined))
  })

  route('POST', '/updates/rolling/:task', 'Replace the dynamic services of a task that run an outdated bridge (empty first, new service before the old one stops; body: warnSeconds) (job)', async (event, p) => {
    const b = await body<{ warnSeconds?: number }>(event).catch(() => ({} as { warnSeconds?: number }))
    const t = getTask(p.task!)
    return startJob('bridge.rolling', t.name, actorOf(event), job => rollingReplace(t.name, job, b?.warnSeconds !== undefined ? Number(b.warnSeconds) : undefined))
  })
}
