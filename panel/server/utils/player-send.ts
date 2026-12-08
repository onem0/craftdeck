// Sending a player through the proxy with an answer. The proxy bridge tries the connection ("player.send"
// request) and reports whether the player arrived – an unknown or unreachable target is an error, never "ok".
// No imports of the panel: the unit test (test/unit/player-send.ts) runs this file on its own.

/** The request a proxy bridge answers (VelocityBridge → SendRequest). */
export const PLAYER_SEND_OP = 'player.send'

export interface ProxyAnswer { ok: boolean; message: string; data?: any }
/** confirmed: false – sent through a proxy bridge that is too old to report whether the player arrived. */
export interface SendOutcome { ok: boolean; message: string; proxy?: string; confirmed?: boolean }

/**
 * Asks the proxies in this order (the one the player is on first) until one of them has the player.
 * "not here" goes on to the next proxy; any other answer of the proxy that has the player is the result.
 * Proxies whose bridge predates "player.send" get the old send without an answer (legacy) – as before the update,
 * until the proxy is restarted with the new bridge.
 */
export async function sendThroughProxies (proxies: string[], ask: (proxy: string) => Promise<ProxyAnswer>,
  legacy?: (proxy: string) => boolean): Promise<SendOutcome> {
  if (!proxies.length) return { ok: false, message: 'no proxy is connected to the panel' }
  const tooOld: string[] = []
  let failed: string | null = null
  for (const proxy of proxies) {
    let r: ProxyAnswer
    try { r = await ask(proxy) } catch (e: any) { r = { ok: false, message: String(e?.statusMessage || e?.message || e) } }
    if (r.ok) return { ok: true, message: r.message || 'sent', proxy, confirmed: true }
    if (r.data && r.data.here === false) continue
    // a bridge older than this panel knows no "player.send" – it can only send without an answer
    if (/^unsupported here: /.test(r.message || '')) { tooOld.push(proxy); continue }
    if (/ is not connected$|^no answer from /.test(r.message || '')) { failed ??= r.message; continue }
    return { ok: false, message: r.message || 'not sent', proxy }
  }
  if (tooOld.length) {
    const hint = `the craftdeck bridge on ${tooOld.join(', ')} is too old to confirm a send – update the proxy bridge (craftdeck update bridges)`
    const sent = legacy ? tooOld.filter(p => legacy(p)) : []
    if (sent.length) return { ok: true, message: `sent without confirmation: ${hint}`, proxy: sent[0], confirmed: false }
    return { ok: false, message: hint, proxy: tooOld[0] }
  }
  if (failed) return { ok: false, message: failed }
  return { ok: false, message: 'the player is not online' }
}
