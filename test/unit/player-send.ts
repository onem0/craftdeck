// Unit test of sending a player through the proxy: the answer of the proxy that has the player decides; an
// unknown/unreachable target, an old bridge without answers or no proxy at all is never "ok":
//   node --experimental-strip-types --no-warnings test/unit/player-send.ts
import { PLAYER_SEND_OP, sendThroughProxies, type ProxyAnswer } from '../../panel/server/utils/player-send.ts'

let bad = 0
function check (name: string, ok: boolean, got?: unknown) {
  if (!ok) bad++
  console.log((ok ? 'OK   ' : 'FAIL ') + name + (ok ? '' : ` -> ${JSON.stringify(got)}`))
}

const NOT_HERE: ProxyAnswer = { ok: false, message: 'the player is not on this proxy', data: { here: false } }
const OLD: ProxyAnswer = { ok: false, message: 'unsupported here: player.send' }

/** Fake proxies: name -> answer (or an error to throw); records who was asked. */
function proxies (answers: Record<string, ProxyAnswer | Error>) {
  const asked: string[] = []
  const ask = async (p: string) => {
    asked.push(p)
    const a = answers[p]
    if (a instanceof Error) throw a
    return a ?? NOT_HERE
  }
  return { asked, ask }
}

check('op name the bridge answers', PLAYER_SEND_OP === 'player.send')

{
  const r = await sendThroughProxies([], async () => ({ ok: true, message: '' }))
  check('no proxy connected: error', !r.ok && /no proxy/.test(r.message), r)
}
{
  const f = proxies({ proxy: { ok: true, message: 'Alex sent to smp-1', data: { server: 'smp-1' } } })
  const r = await sendThroughProxies(['proxy'], f.ask)
  check('arrived: ok with the message of the proxy', r.ok && r.message === 'Alex sent to smp-1' && r.proxy === 'proxy', r)
}
{
  // the issue: craftdeck send <uuid> service:smp-1 while the proxy does not know smp-1
  const f = proxies({ proxy: { ok: false, message: 'the proxy does not know smp-1 (unknown or not running)' } })
  const r = await sendThroughProxies(['proxy'], f.ask)
  check('unknown target: not ok, reason of the proxy', !r.ok && /does not know smp-1/.test(r.message), r)
}
{
  const f = proxies({ proxy: { ok: false, message: 'smp-1 is not reachable: Connection refused' } })
  const r = await sendThroughProxies(['proxy'], f.ask)
  check('unreachable target: not ok', !r.ok && /not reachable/.test(r.message), r)
}
{
  const f = proxies({ proxy: { ok: false, message: 'smp-1 did not answer within 10 s' } })
  const r = await sendThroughProxies(['proxy'], f.ask)
  check('target without answer: not ok', !r.ok && /did not answer/.test(r.message), r)
}
{
  const f = proxies({ proxy: OLD })
  const r = await sendThroughProxies(['proxy'], f.ask)
  check('old bridge (no player.send): error, not ok', !r.ok && /too old/.test(r.message) && r.proxy === 'proxy', r)
}
{
  const f = proxies({ proxy: { ok: false, message: 'no answer from proxy within 15 s' } })
  const r = await sendThroughProxies(['proxy'], f.ask)
  check('proxy without answer: error', !r.ok && /no answer/.test(r.message), r)
}
{
  const f = proxies({ proxy: new Error('proxy is not connected') })
  const r = await sendThroughProxies(['proxy'], f.ask)
  check('proxy gone meanwhile: error', !r.ok && /not connected/.test(r.message), r)
}
{
  const f = proxies({})
  const r = await sendThroughProxies(['a', 'b'], f.ask)
  check('player on no proxy: not online, both asked', !r.ok && /not online/.test(r.message) && f.asked.join() === 'a,b', { r, asked: f.asked })
}
{
  const f = proxies({ b: { ok: true, message: 'sent' } })
  const r = await sendThroughProxies(['a', 'b'], f.ask)
  check('player on the second proxy: ok from b', r.ok && r.proxy === 'b', r)
}
{
  const f = proxies({ a: { ok: false, message: 'the proxy does not know smp-1 (unknown or not running)' }, b: { ok: true, message: 'sent' } })
  const r = await sendThroughProxies(['a', 'b'], f.ask)
  check('the proxy that has the player decides – b is not asked', !r.ok && f.asked.join() === 'a', { r, asked: f.asked })
}
{
  const f = proxies({ a: OLD, b: { ok: true, message: 'sent' } })
  const r = await sendThroughProxies(['a', 'b'], f.ask)
  check('old bridge on a, player on b: ok from b', r.ok && r.proxy === 'b', r)
}
// review: a proxy bridge from before player.send gets the old send without an answer until it is restarted
{
  const f = proxies({ proxy: OLD })
  const sent: string[] = []
  const r = await sendThroughProxies(['proxy'], f.ask, p => { sent.push(p); return true })
  check('old bridge: sent the old way, ok without confirmation', r.ok && r.confirmed === false && sent.join() === 'proxy' && /without confirmation/.test(r.message) && /update/.test(r.message), { r, sent })
}
{
  const f = proxies({ proxy: OLD })
  const r = await sendThroughProxies(['proxy'], f.ask, () => false)
  check('old bridge, old send not delivered: error', !r.ok && /too old/.test(r.message), r)
}
{
  const f = proxies({ a: OLD, b: OLD })
  const sent: string[] = []
  const r = await sendThroughProxies(['a', 'b'], f.ask, p => { sent.push(p); return true })
  check('two old bridges: both get the old send (as before)', r.ok && r.confirmed === false && sent.join() === 'a,b', { r, sent })
}
{
  const f = proxies({ a: OLD, b: { ok: true, message: 'sent' } })
  const sent: string[] = []
  const r = await sendThroughProxies(['a', 'b'], f.ask, p => { sent.push(p); return true })
  check('old bridge on a, player on b (new): confirmed by b, no old send', r.ok && r.confirmed === true && r.proxy === 'b' && sent.length === 0, { r, sent })
}
{
  const f = proxies({ a: OLD, b: { ok: false, message: 'the proxy does not know smp-9 (unknown or not running)' } })
  const sent: string[] = []
  const r = await sendThroughProxies(['a', 'b'], f.ask, p => { sent.push(p); return true })
  check('player on a new proxy that refuses: error, no old send', !r.ok && /smp-9/.test(r.message) && sent.length === 0, { r, sent })
}
{
  const f = proxies({ proxy: { ok: true, message: 'sent' } })
  const r = await sendThroughProxies(['proxy'], f.ask, () => true)
  check('new bridge: confirmed', r.ok && r.confirmed === true, r)
}
{
  const f = proxies({ a: { ok: false, message: 'You are in maintenance' } })
  const r = await sendThroughProxies(['a'], f.ask)
  check('denied by a guard (maintenance): not ok with the reason', !r.ok && r.message === 'You are in maintenance', r)
}

console.log(bad === 0 ? '\nall passed' : `\n${bad} failed`)
process.exit(bad === 0 ? 0 : 1)
