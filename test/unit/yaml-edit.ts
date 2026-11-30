// Unit test of the visual YAML editor's edits (only the edited spot may change):
//   node --experimental-strip-types --no-warnings test/unit/yaml-edit.ts [folder with .yml files]
// With a folder, every value, entry, list and section of every file there is also changed once and checked.
import { readdirSync, readFileSync } from 'node:fs'
import { parseYaml, yamlTree, yamlSetValue, yamlRemove, yamlAppend, yamlAddKey } from '../../panel/app/utils/yamlEdit.ts'
import type { EditResult, YNode } from '../../panel/app/utils/yamlEdit.ts'

const BASE = `# Header comment

# about enabled
enabled: true
name: Lobby
prefix: '&7[Lobby] '
max-players: 20
ratio: 0.5
empty:
nothing: ~
worlds:
  - world
  - world_nether # the nether
spigot-style:
- a
- b
flow: [x, y]
none: []
messages:
    # greeting doc
    greeting: "Hello\\nWorld"
    bye: Bye
items:
- id: 1
  name: one
- id: 2
  name: two
# about last
last: value
`

const cases: [string, () => EditResult, string][] = [
  ['bool', () => yamlSetValue(BASE, ['enabled'], false), BASE.replace('enabled: true', 'enabled: false')],
  ['plain string stays plain', () => yamlSetValue(BASE, ['name'], 'Lobby 2'), BASE.replace('name: Lobby', 'name: Lobby 2')],
  ['quoted string keeps quotes', () => yamlSetValue(BASE, ['prefix'], "&a[It's] "), BASE.replace("prefix: '&7[Lobby] '", "prefix: '&a[It''s] '")],
  ['"yes" is quoted (YAML 1.1 bool)', () => yamlSetValue(BASE, ['name'], 'yes'), BASE.replace('name: Lobby', "name: 'yes'")],
  ['number', () => yamlSetValue(BASE, ['max-players'], 50), BASE.replace('max-players: 20', 'max-players: 50')],
  ['float keeps .0', () => yamlSetValue(BASE, ['ratio'], 2), BASE.replace('ratio: 0.5', 'ratio: 2.0')],
  ['number source', () => yamlSetValue(BASE, ['max-players'], 1e3, { numberSource: '1000' }), BASE.replace('max-players: 20', 'max-players: 1000')],
  ['empty value gets a value', () => yamlSetValue(BASE, ['empty'], 'abc'), BASE.replace('empty:\n', 'empty: abc\n')],
  ['~ gets a value', () => yamlSetValue(BASE, ['nothing'], 3), BASE.replace('nothing: ~', 'nothing: 3')],
  ['double quoted with newline stays one line', () => yamlSetValue(BASE, ['messages', 'greeting'], 'Hi\nthere'), BASE.replace('"Hello\\nWorld"', '"Hi\\nthere"')],
  ['list item with comment', () => yamlSetValue(BASE, ['worlds', 1], 'nether'), BASE.replace('- world_nether # the nether', '- nether # the nether')],
  ['y stays a string (SnakeYAML)', () => yamlRemove(BASE, ['flow', 0]), BASE.replace('[x, y]', '[ y ]')],
  ['on/off keeps its style', () => yamlSetValue('pvp: On\n', ['pvp'], false), 'pvp: Off\n'],
  ['flow item', () => yamlSetValue(BASE, ['flow', 0], 'z'), BASE.replace('[x, y]', '[z, y]')],
  ['append to list', () => yamlAppend(BASE, ['worlds'], 'world_the_end'), BASE.replace('  - world_nether # the nether\n', '  - world_nether # the nether\n  - world_the_end\n')],
  ['append to unindented list', () => yamlAppend(BASE, ['spigot-style'], 'c'), BASE.replace('- b\n', '- b\n- c\n')],
  ['append to flow list', () => yamlAppend(BASE, ['flow'], 'w'), BASE.replace('[x, y]', '[ x, y, w ]')],
  ['append to []', () => yamlAppend(BASE, ['none'], 'first'), BASE.replace('none: []', 'none: [ first ]')],
  ['append copies the last section', () => yamlAppend(BASE, ['items']), BASE.replace('  name: two\n', '  name: two\n- id: 2\n  name: two\n')],
  ['remove key with its comment', () => yamlRemove(BASE, ['enabled']), BASE.replace('# about enabled\nenabled: true\n', '')],
  ['remove list item', () => yamlRemove(BASE, ['worlds', 0]), BASE.replace('  - world\n', '')],
  ['remove nested key with comment', () => yamlRemove(BASE, ['messages', 'greeting']), BASE.replace('    # greeting doc\n    greeting: "Hello\\nWorld"\n', '')],
  ['remove first key of a list item', () => yamlRemove(BASE, ['items', 0, 'id']), BASE.replace('- id: 1\n  name: one', '- name: one')],
  ['remove the only item', () => yamlRemove(yamlRemove(BASE, ['spigot-style', 0]).text, ['spigot-style', 0]), BASE.replace('spigot-style:\n- a\n- b\n', 'spigot-style: []\n')],
  ['remove from flow list', () => yamlRemove(BASE, ['flow', 0]), BASE.replace('[x, y]', '[ y ]')],
  ['add key to a section', () => yamlAddKey(BASE, ['messages'], 'welcome', 'Hi there'), BASE.replace('    bye: Bye\n', '    bye: Bye\n    welcome: Hi there\n')],
  ['add key at the top level', () => yamlAddKey(BASE, [], 'new-list', 'list'), BASE + 'new-list: []\n'],
  ['add key needs quotes', () => yamlAddKey(BASE, [], 'on', 0), BASE + '"on": 0\n'],
  ['add key to an empty file', () => yamlAddKey('', [], 'a', true), 'a: true\n'],
  ['CRLF is kept', () => yamlAddKey('a: 1\r\nb: 2\r\n', [], 'c', 3), 'a: 1\r\nb: 2\r\nc: 3\r\n']
]

let bad = 0
for (const [name, fn, want] of cases) {
  let got = ''
  let note = ''
  try { const r = fn(); got = r.text; if (r.reformatted) note = ' (reformatted)' } catch (e: any) { got = 'ERROR ' + e.message }
  const ok = got === want && !note
  if (!ok) bad++
  console.log((ok ? 'OK   ' : 'FAIL ') + name + note)
  if (!ok) console.log('  want: ' + JSON.stringify(want) + '\n  got:  ' + JSON.stringify(got))
}

// errors that must be reported, not written
for (const [name, fn] of [['duplicate key', () => yamlAddKey(BASE, [], 'name', 'x')], ['missing path', () => yamlSetValue(BASE, ['nope'], 1)]] as [string, () => unknown][]) {
  let threw = false
  try { fn() } catch { threw = true }
  if (!threw) bad++
  console.log((threw ? 'OK   ' : 'FAIL ') + name + ' is refused')
}

// optional: every node of real files
const dir = process.argv[2]
if (dir) {
  const walk = (n: YNode, out: YNode[] = []) => { out.push(n); for (const c of n.children || []) walk(c, out); return out }
  let ops = 0, reformatted = 0, errors = 0
  for (const f of readdirSync(dir).filter(x => /\.ya?ml$/.test(x))) {
    const src = readFileSync(`${dir}/${f}`, 'utf8')
    const p = parseYaml(src)
    const root = p.doc && yamlTree(p.doc)
    if (!root) continue
    for (const n of walk(root)) {
      const run = (fn: () => EditResult) => { ops++; try { if (fn().reformatted) { reformatted++; console.log(`  reformatted: ${f} ${JSON.stringify(n.path)}`) } } catch (e: any) { errors++; console.log(`  error: ${f} ${JSON.stringify(n.path)} ${e.message}`) } }
      if (n.kind === 'scalar' && !n.readonly) run(() => yamlSetValue(src, n.path, n.type === 'number' ? Number(n.value) + 1 : n.type === 'bool' ? !n.value : String(n.value ?? '') + ' x'))
      if (n.path.length) run(() => yamlRemove(src, n.path))
      if (n.kind === 'seq') run(() => yamlAppend(src, n.path, n.children!.length && n.children!.at(-1)!.kind !== 'scalar' ? undefined : 'new'))
      if (n.kind === 'map') run(() => yamlAddKey(src, n.path, 'zz-new', 'x'))
    }
  }
  console.log(`${ops} edits on real files: ${reformatted} reformatted, ${errors} errors`)
  if (errors) bad++
}

console.log(bad ? `RESULT: ${bad} FAILURES` : 'RESULT: all OK')
process.exit(bad ? 1 : 0)
