// Sending a player through the proxy with an answer. The proxy bridge tries the connection ("player.send"
// request) and reports whether the player arrived – an unknown or unreachable target is an error, never "ok".
// No imports of the panel: the unit test (test/unit/player-send.ts) runs this file on its own.

/** The request a proxy bridge answers (VelocityBridge → SendRequest). */
export const PLAYER_SEND_OP = 'player.send'

export interface ProxyAnswer { ok: boolean; message: string; data?: any }
export interface SendOutcome { ok: boolean; message: string; proxy?: string }

/**
 * Asks the proxies in this order (the one the player is on first) until one of them has the player.
 * "not here" goes on to the next proxy; any other answer of the proxy that has the player is the result.
 */
export async function sendThroughProxies (proxies: string[], ask: (proxy: string) => Promise<ProxyAnswer>): Promise<SendOutcome> {
  if (!proxies.length) return { ok: false, message: 'no proxy is connected to the panel' }
  let tooOld: string | null = null
  let failed: string | null = null
  for (const proxy of proxies) {
    let r: ProxyAnswer
    try { r = await ask(proxy) } catch (e: any) { r = { ok: false, message: String(e?.statusMessage || e?.message || e) } }
    if (r.ok) return { ok: true, message: r.message || 'sent', proxy }
    if (r.data && r.data.here === false) continue
    // a bridge older than this panel knows no "player.send" – it could only send without an answer
    if (/^unsupported here: /.test(r.message || '')) { tooOld ??= proxy; continue }
    if (/ is not connected$|^no answer from /.test(r.message || '')) { failed ??= r.message; continue }
    return { ok: false, message: r.message || 'not sent', proxy }
  }
  if (tooOld) return { ok: false, message: `the craftdeck bridge on ${tooOld} is too old to confirm a send – update the proxy bridge (craftdeck update bridges)`, proxy: tooOld }
  if (failed) return { ok: false, message: failed }
  return { ok: false, message: 'the player is not online' }
}
