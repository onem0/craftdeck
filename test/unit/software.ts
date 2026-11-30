// Unit test of the memory input (node and panel accept the same sizes) and the server software registry:
//   node --experimental-strip-types --no-warnings test/unit/software.ts
import { normalizeMemory as nodeMemory } from '../../panel/server/utils/cloud.ts'
import { normalizeMemory as panelMemory } from '../../panel/app/utils/memory.ts'
import { SOFTWARE, SERVER_TYPES, behindProxy, isProxyType, isServerType, software, softwareList } from '../../panel/server/utils/software.ts'

let bad = 0
function check (name: string, ok: boolean, got?: unknown) {
  if (!ok) bad++
  console.log((ok ? 'OK   ' : 'FAIL ') + name + (ok ? '' : ` -> ${JSON.stringify(got)}`))
}

const memory: [unknown, string | null][] = [
  ['512M', '512M'], ['512m', '512M'], ['2G', '2G'], ['2g', '2G'], [' 1536 MB ', '1536M'], ['2 GB', '2G'], ['768mb', '768M'],
  ['128M', '128M'], ['127M', null], ['1.5G', null], ['512', null], ['2T', null], ['', null], [null, null], ['-1G', null], ['0G', null],
  ['1G; rm -rf /', null], ['0512M', '512M']
]
for (const [input, want] of memory) {
  check(`node memory ${JSON.stringify(input)} -> ${want}`, nodeMemory(input) === want, nodeMemory(input))
  check(`panel memory ${JSON.stringify(input)} -> ${want}`, panelMemory(input) === want, panelMemory(input))
}

check('types', SERVER_TYPES.join() === 'paper,purpur,folia,fabric,vanilla,velocity', SERVER_TYPES)
check('only velocity is a proxy', SERVER_TYPES.filter(isProxyType).join() === 'velocity')
check('vanilla is never behind the proxy', !behindProxy('vanilla') && behindProxy('paper') && behindProxy('purpur') && behindProxy('folia') && behindProxy('fabric'))
check('fabric: mods, FabricProxy-Lite forwarding, no bridge', software('fabric').addons?.dir === 'mods' && software('fabric').forwarding === 'fabric' && software('fabric').bridge === null)
check('folia: no bridge (not folia-supported), LuckPerms yes', software('folia').bridge === null && software('folia').luckperms === 'paper')
check('vanilla: no plugins', software('vanilla').addons === null)
check('paperclip runtime only for Paper forks', SERVER_TYPES.filter(t => SOFTWARE[t].paperclip).join() === 'paper,purpur,folia')
check('jar names are unique', new Set(SERVER_TYPES.map(t => SOFTWARE[t].jar)).size === SERVER_TYPES.length)
check('isServerType rejects unknown', !isServerType('bukkit') && !isServerType(undefined) && isServerType('vanilla'))
check('softwareList for the panel', softwareList().length === SERVER_TYPES.length && softwareList().find(s => s.id === 'vanilla')?.proxied === false)

console.log(bad ? `RESULT: ${bad} FAILURES` : 'RESULT: all OK')
process.exit(bad ? 1 : 0)
