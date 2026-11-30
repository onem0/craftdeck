// Unit test of the module checklist of the MCP token editor (panel/app/utils/mcpModules.ts):
//   node --experimental-strip-types --no-warnings test/unit/mcp-modules.ts
// What is ticked must be stored with the same meaning, and "nothing ticked" must never be stored (an empty list means
// "all" on the server).
import { moduleAccessFromGrant, grantFromModuleAccess, moduleAccessProblem } from '../../panel/app/utils/mcpModules.ts'

let bad = 0
function check (name: string, got: unknown, want: unknown): void {
  const pass = JSON.stringify(got) === JSON.stringify(want)
  if (!pass) bad++
  console.log((pass ? 'OK   ' : 'FAIL ') + name + (pass ? '' : ` -> got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`))
}
const round = (kind: any, g: any) => grantFromModuleAccess(kind, moduleAccessFromGrant(kind, g))

// nothing set = everything, shown as the first box ticked
check('settings: no limits = every setting', [moduleAccessFromGrant('module.settings', {}).all, round('module.settings', {})], [true, {}])
check('settings: ticked settings and whole modules', round('module.settings', { limits: { keys: ['shop/prices.apple', 'lobby/*'], scopes: ['network', 'service:main'] } }), { limits: { keys: ['shop/prices.apple', 'lobby/*'], scopes: ['network', 'service:main'] } })
check('settings: ticks are what the list shows', moduleAccessFromGrant('module.settings', { limits: { keys: ['shop/prices.apple', 'lobby/*'] } }).picked, ['shop/prices.apple', 'lobby/*'])
// rules of 0.7/0.8 (targets AND keys) become keys with the same meaning
check('settings: module targets only = whole modules', round('module.settings', { targets: ['shop', 'lobby'] }), { limits: { keys: ['shop/*', 'lobby/*'] } })
check('settings: targets x unprefixed keys', round('module.settings', { targets: ['shop'], limits: { keys: ['prices.*', 'maintenance.enabled=false'] } }), { limits: { keys: ['shop/prices.*', 'shop/maintenance.enabled=false'] } })
check('settings: prefixed keys outside the targets are dropped (they never applied)', round('module.settings', { targets: ['shop'], limits: { keys: ['shop/a', 'bridge/b'] } }), { limits: { keys: ['shop/a'] } })
check('settings: patterns the list cannot show are kept apart', moduleAccessFromGrant('module.settings', { limits: { keys: ['shop/prices.*', 'motd.*', 'shop/x'] } }).extra, ['shop/prices.*', 'motd.*'])
check('settings: targets that leave nothing are not "everything"', [moduleAccessFromGrant('module.settings', { targets: ['shop'], limits: { keys: ['bridge/b'] } }).all, moduleAccessProblem(moduleAccessFromGrant('module.settings', { targets: ['shop'], limits: { keys: ['bridge/b'] } }))], [false, 'nothing'])
// actions
check('actions: ticked actions, whole modules, services', round('module.action', { targets: ['shop/reward', 'lobby'], limits: { services: ['main'], params: ['amount=?'] } }), { targets: ['shop/reward', 'lobby'], limits: { params: ['amount=?'], services: ['main'] } })
check('actions: module id = all of its actions', moduleAccessFromGrant('module.action', { targets: ['lobby'] }).picked, ['lobby/*'])
// read
check('read: ticked modules', round('module.read', { targets: ['shop'] }), { targets: ['shop'] })
check('read: globs are kept apart', moduleAccessFromGrant('module.read', { targets: ['sh*', 'shop'] }), { all: false, picked: ['shop'], whereAll: true, where: [], extra: ['sh*'], extraWhere: [], keep: {} })
// nothing ticked must not be saved
const empty = moduleAccessFromGrant('module.settings', {}); empty.all = false
check('nothing ticked is a problem', moduleAccessProblem(empty), 'nothing')
const noWhere = moduleAccessFromGrant('module.settings', { limits: { keys: ['shop/a'] } }); noWhere.whereAll = false
check('no place ticked is a problem', moduleAccessProblem(noWhere), 'where')
check('ticked is fine', moduleAccessProblem(moduleAccessFromGrant('module.action', { targets: ['shop/reward'] })), null)

console.log(bad ? `RESULT: ${bad} FAILURES` : 'RESULT: all OK')
process.exit(bad ? 1 : 0)
