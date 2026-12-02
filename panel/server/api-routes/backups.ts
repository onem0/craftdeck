// Backup routes (docs/backups.md): targets, plans, runs, snapshots, restore, download, safety backups, cloud sign-in.
// Not below /servers/:id – those would be passed on to the node agent of a remote service.

export function registerBackupRoutes (): void {
  route('GET', '/backups', 'Backups: targets, plans (next and last run), safety settings, recent runs, warnings', () => backupOverview())

  route('GET', '/backups/types', 'Kinds of targets and their fields, include shortcuts, default excludes, the retention preset', () => ({
    types: TARGET_TYPES,
    shortcuts: INCLUDE_SHORTCUTS,
    defaultExcludes: SERVER_DEFAULT_EXCLUDES,
    retention: RETENTION_PRESET,
    tools: backupToolsInfo()
  }))

  // ---------------------------------------------------------------- targets

  route('POST', '/backups/targets', 'New target (body: name, type, path, options, secrets, key?): tested, repository created (job)', async (event) => {
    const b = await body<TargetInput>(event)
    targetType(String(b.type))
    return startJob('backup.target.create', b.name ? String(b.name).slice(0, 80) : null, actorOf(event), async (job) => targetView(await createTarget(b, job)))
  })

  route('PUT', '/backups/targets/:id', 'Change a target (body: name, path, options, secrets – empty secrets are kept) (job)', async (event, p) => {
    getTarget(p.id!)
    const b = await body<TargetInput>(event)
    return startJob('backup.target.update', p.id!, actorOf(event), async () => targetView(await updateTarget(p.id!, b)))
  })

  route('DELETE', '/backups/targets/:id', 'Remove a target from craftdeck (its backups stay where they are; the key is kept in the archive)', (event, p) => {
    deleteTarget(p.id!)
    audit(actorOf(event), 'backup.target.delete', p.id!)
    return { ok: true }
  })

  route('POST', '/backups/targets/:id/test', 'Write, read and delete a test file at the target', async (event, p) => {
    const r = await testTarget(getTarget(p.id!), null)
    audit(actorOf(event), 'backup.target.test', p.id!)
    return r
  })

  route('POST', '/backups/targets/:id/check', 'Check the repository of a target (body: readData – also read 5 % of the data) (job)', async (event, p) => {
    const t = getTarget(p.id!)
    const b = await body<{ readData?: boolean }>(event)
    return startJob('backup.check', t.id, actorOf(event), job => backupExclusive(`check of ${t.name}`, job, () => checkTargetLocked(t, job, !!b.readData)))
  })

  route('POST', '/backups/targets/:id/refresh', 'List the backups at the target again', async (_e, p) => {
    const t = getTarget(p.id!)
    const n = await backupExclusive('snapshot list', null, () => refreshSnapshotsLocked(t))
    return { snapshots: n }
  })

  route('GET', '/backups/targets/:id/kit', 'Recovery kit of a target: settings, credentials and the key of its repository (keep it somewhere else!)', (event, p) => {
    const kit = recoveryKit(p.id!)
    audit(actorOf(event), 'backup.kit', p.id!)
    setHeader(event, 'content-disposition', `attachment; filename="craftdeck-recovery-kit-${p.id}.json"`)
    return kit
  })

  route('POST', '/backups/targets/:id/kit-confirmed', 'Mark the recovery kit of a target as stored safely', (event, p) => {
    getTarget(p.id!)
    audit(actorOf(event), 'backup.kit.confirmed', p.id!)
    return setTargetState(p.id!, { kitConfirmedAt: new Date().toISOString() })
  })

  route('POST', '/backups/targets/:id/reset-host-key', 'SFTP: forget the pinned host key (the next test pins the new one)', (event, p) => {
    if (getTarget(p.id!).type !== 'sftp') throw createError({ statusCode: 400, statusMessage: 'only for SFTP targets' })
    forgetSftpHostKey(p.id!)
    audit(actorOf(event), 'backup.target.reset-host-key', p.id!)
    return { ok: true }
  })

  route('POST', '/backups/kit', 'Import a recovery kit (body: the kit) – the target with its key, e.g. on a new installation (job)', async (event) => {
    const b = await body(event)
    return startJob('backup.kit.import', null, actorOf(event), async (job) => {
      const t = await importRecoveryKit(b, job)
      const n = await backupExclusive('snapshot list', job, () => refreshSnapshotsLocked(t))
      jobLog(job, `${n} backup(s) found at ${t.name}`)
      return targetView(t)
    })
  })

  // ---------------------------------------------------------------- plans

  route('POST', '/backups/plans', 'New plan (body: name, sources, include, exclude, mode, compression, targets, schedule, retention, consistency)', async (event) => {
    const p = savePlan(validatePlan(await body(event)), true)
    audit(actorOf(event), 'backup.plan.create', p.id, { sources: p.sources, targets: p.targets })
    return p
  })

  route('PUT', '/backups/plans/:id', 'Change a plan', async (event, p) => {
    const plan = savePlan(validatePlan(await body(event), getPlan(p.id!)), false)
    audit(actorOf(event), 'backup.plan.update', plan.id, { sources: plan.sources, targets: plan.targets, enabled: plan.enabled })
    return plan
  })

  route('DELETE', '/backups/plans/:id', 'Delete a plan (its backups stay at the targets)', (event, p) => {
    deletePlan(p.id!)
    audit(actorOf(event), 'backup.plan.delete', p.id!)
    return { ok: true }
  })

  route('POST', '/backups/plans/:id/run', 'Run a plan now (body: sources – only these of its sources) (job)', async (event, p) => {
    const b = await body<{ sources?: string[] }>(event)
    return startPlanRun(p.id!, { reason: 'manual', actor: actorOf(event), sources: Array.isArray(b.sources) ? b.sources.map(String) : undefined })
  })

  route('POST', '/backups/retention-preview', 'What a retention keeps with a schedule (body: retention, cron, timezone): number of backups and the oldest', async (event) => {
    const b = await body<{ retention?: unknown; cron?: string; timezone?: string }>(event)
    return retentionPreview(validateRetention(b.retention), b.cron || '0 3 * * *', b.timezone)
  })

  // ---------------------------------------------------------------- runs, snapshots

  route('GET', '/backups/runs', 'Backup and restore runs (query: plan, source, target, kind, limit, before)', (event) => {
    const q = getQuery(event)
    return listRuns({ plan: q.plan ? String(q.plan) : undefined, source: q.source ? String(q.source) : undefined, target: q.target ? String(q.target) : undefined, kind: q.kind ? String(q.kind) : undefined, limit: q.limit ? Number(q.limit) : undefined, before: q.before ? Number(q.before) : undefined })
  })

  route('GET', '/backups/snapshots', 'Backups at the targets as last listed (query: source, target, refresh=1 lists the targets again)', async (event) => {
    const q = getQuery(event)
    if (q.refresh) {
      for (const t of getConfig().backups.targets) if (!q.target || q.target === t.id) await backupExclusive('snapshot list', null, () => refreshSnapshotsLocked(t)).catch(() => {})
    }
    return listSnapshots({ source: q.source ? String(q.source) : undefined, target: q.target ? String(q.target) : undefined, limit: q.limit ? Number(q.limit) : undefined })
  })

  route('GET', '/backups/files', 'One folder of an incremental backup (query: target, snapshot, path)', (event) => {
    const q = getQuery(event)
    return browseSnapshot(String(q.target || ''), String(q.snapshot || ''), String(q.path || '.'))
  })

  route('GET', '/backups/download', 'Download a backup: an incremental one (or a folder/file of it) as ZIP, an archive as it is (query: target, snapshot, path)', async (event) => {
    const q = getQuery(event)
    const target = String(q.target || ''), snapshot = String(q.snapshot || ''), path = q.path ? String(q.path) : undefined
    const { name, type } = await downloadName(target, snapshot, path)
    audit(actorOf(event), 'backup.download', target, { snapshot, path })
    const res = event.node.res
    res.statusCode = 200
    res.setHeader('content-type', type)
    res.setHeader('content-disposition', `attachment; filename="${name.replace(/"/g, '')}"`)
    res.setHeader('cache-control', 'no-store')
    ;(event as any)._handled = true
    try {
      await downloadBackup(target, snapshot, path, res)
    } catch (e: any) {
      console.error('[craftdeck] backup download', e.message)
      res.destroy()
    }
    res.end()
    return undefined
  })

  route('POST', '/backups/restore', 'Restore a backup (body: target, snapshot, paths, start, warnSeconds, safety, into): servers are stopped, backed up first and started again (job)', async (event) => {
    const b = await body<RestoreRequest>(event)
    return startRestore(b, actorOf(event))
  })

  // ---------------------------------------------------------------- safety backups

  route('PUT', '/backups/safety', 'Safety backups before risky actions (body: enabled, target, keepLast, minIntervalMinutes, on)', async (event) => {
    const s = validateSafety(await body(event))
    updateConfig(c => { c.backups.safety = s })
    audit(actorOf(event), 'backup.safety.settings', null, s)
    return s
  })

  route('POST', '/backups/safety/seed', 'A first safety backup of every static server now (body: servers – only these) (job)', async (event) => {
    const b = await body<{ servers?: string[] }>(event)
    return startSafetySeed(actorOf(event), Array.isArray(b.servers) ? b.servers.map(String) : undefined)
  })

  // ---------------------------------------------------------------- cloud drives

  route('POST', '/backups/oauth/start', 'Sign in to a cloud drive (body: type drive|onedrive|dropbox, clientId, clientSecret): the address to open', async (event) => {
    const b = await body<{ type?: string; clientId?: string; clientSecret?: string }>(event)
    return oauthStart(String(b.type), { clientId: b.clientId || undefined, clientSecret: b.clientSecret || undefined })
  })

  route('POST', '/backups/oauth/finish', 'Finish the sign-in (body: session, redirect – the address the browser was sent to): the token for the new target', async (event) => {
    const b = await body<{ session?: string; redirect?: string }>(event)
    const r = await oauthFinish(String(b.session), String(b.redirect || ''))
    audit(actorOf(event), 'backup.oauth', null, { options: Object.keys(r.options) })
    return r
  })

  route('POST', '/backups/oauth/cancel', 'Cancel a sign-in', () => { oauthCancel(); return { ok: true } })

}
