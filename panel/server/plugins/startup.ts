// Runs once when the panel starts: database, scheduler, cloud manager, autostart after a reboot.
import { readFileSync } from 'node:fs'

export default defineNitroPlugin(() => {
  try {
    ensureHome()
    useDb()
    readToken() // creates ~/.craftdeck/api-token (600) on the first start
    startScheduler()
    startCloudManager()
    autostartAfterBoot().catch(e => console.error('[craftdeck] autostart', e))
    console.log(`[craftdeck] panel ${PANEL_VERSION} ready – home ${CRAFTDECK_HOME}`)
  } catch (e) {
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
