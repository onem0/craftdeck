// Runs once when the panel starts: database, scheduler, cloud manager, updater, web pages port, autostart after a reboot.
// CRAFTDECK_SMOKE=1 (the updater's smoke test of a new build): only the database and the API – no manager,
// no scheduler, no autostart, nothing that could touch a server.
import { readFileSync } from 'node:fs'

export default defineNitroPlugin(() => {
  const smoke = process.env.CRAFTDECK_SMOKE === '1'
  if (IS_AGENT) {
    // a node agent: the panel decides everything – no manager, scheduler, updater, setup or autostart here
    try {
      ensureHome()
      useDb()
      getConfig()
      agentToken()
      ;(globalThis as any).__craftdeckConnect = agentWebConnect // the panel's connections to web ports of the services
      agentCleanBackupSecrets()
      const removed = agentCleanup().removed
      if (removed.length) console.log(`[craftdeck] removed leftovers: ${removed.join(', ')}`)
      markStartup(true)
      console.log(`[craftdeck] node agent ${buildInfo().id} ready – home ${CRAFTDECK_HOME}`)
    } catch (e: any) {
      markStartup(false, e?.message || String(e))
      console.error('[craftdeck] node agent startup failed', e)
    }
    return
  }
  try {
    ensureHome()
    if (!smoke) applyPendingHomeRestore() // restored network data (Backups → restore of "craftdeck"), before the database opens
    useDb()
    getConfig()
    readToken() // creates the api-token (600) on the first start
    if (!smoke) {
      recordUpdateResult()
      startScheduler()
      startBackupScheduler()
      startNodeLinks()
      startCloudManager()
      startUpdateTimer()
      startWebProxy()
      bootstrapOnStart()
      autostartAfterBoot().catch(e => console.error('[craftdeck] autostart', e))
    }
    markStartup(true)
    console.log(`[craftdeck] panel ${buildInfo().id} ready – home ${CRAFTDECK_HOME}${smoke ? ' (smoke test)' : ''}`)
  } catch (e: any) {
    markStartup(false, e?.message || String(e))
    console.error('[craftdeck] startup failed', e)
  }
})

/** Starts servers marked "autostart" once per boot (not on every panel restart). */
async function autostartAfterBoot (): Promise<void> {
  let boot = ''
  try { boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() } catch { return }
  if (getSetting('last-boot-id') === boot) return
  setSetting('last-boot-id', boot)
  const list = getConfig().servers.filter(s => s.autostart)
  if (!list.length) return
  const who: Actor = { source: 'system', actor: 'autostart' }
  // backends first, proxy last
  const ordered = [...list.filter(s => s.type !== 'velocity'), ...list.filter(s => s.type === 'velocity')]
  startJob('server.autostart', null, who, async (job) => {
    for (const s of ordered) {
      try { await startServer(s, job) } catch (e: any) { jobLog(job, `${s.name}: ${e.message}`) }
    }
  })
}
