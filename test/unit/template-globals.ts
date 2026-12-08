// Unit test: no Vue template of the panel calls a browser global such as confirm().
//   node --experimental-strip-types --no-warnings test/unit/template-globals.ts [file.vue ...]
// A template resolves names on the component, not on window: `@click="confirm(...) && …"` compiles to
// `_ctx.confirm(...)` and throws "confirm is not a function" in the browser – the click does nothing. Every SFC under
// panel/app is compiled with the bindings of its <script setup>; a browser global that is not a binding of the
// component fails the test. Such calls belong into a function of the script.
import { createRequire } from 'node:module'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const panel = fileURLToPath(new URL('../../panel/', import.meta.url))
const { parse, compileScript, compileTemplate } = createRequire(join(panel, 'package.json'))('vue/compiler-sfc')

// names a template may only reach through `window` – Vue allows Math, Date, JSON, console … but not these
const GLOBALS = ['alert', 'confirm', 'prompt', 'print', 'open', 'close', 'window', 'document', 'navigator', 'location', 'history',
  'localStorage', 'sessionStorage', 'fetch', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval',
  'requestAnimationFrame', 'structuredClone', 'atob', 'btoa', 'scrollTo', 'getComputedStyle', 'matchMedia']

let bad = 0
function check (name: string, pass: boolean, detail = ''): void {
  if (!pass) bad++
  console.log((pass ? 'OK   ' : 'FAIL ') + name + (pass ? '' : ` -> ${detail}`))
}

/** The browser globals a component's template calls without having them as a binding. */
function templateGlobals (file: string, source: string): string[] {
  const { descriptor, errors } = parse(source, { filename: file })
  if (errors.length) throw new Error(`${file}: ${errors[0].message}`)
  if (!descriptor.template) return []
  const script = descriptor.scriptSetup || descriptor.script ? compileScript(descriptor, { id: file, inlineTemplate: false }) : null
  const out = compileTemplate({
    source: descriptor.template.content,
    filename: file,
    id: file,
    compilerOptions: { bindingMetadata: script?.bindings, prefixIdentifiers: true }
  })
  if (out.errors.length) throw new Error(`${file}: ${String(out.errors[0])}`)
  const found = new Set<string>()
  for (const m of out.code.matchAll(/\b_ctx\.([A-Za-z_$][\w$]*)/g)) if (GLOBALS.includes(m[1]!)) found.add(m[1]!)
  return [...found]
}

function vueFiles (dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? vueFiles(p) : n.endsWith('.vue') ? [p] : []
  })
}

// the check itself: the pattern of the bug is caught, the fix and local functions of the same name are not
const sfc = (template: string, script = '') => `<template>${template}</template>\n<script setup lang="ts">\n${script}\n</script>\n`
check('detects confirm() in a template', templateGlobals('a.vue', sfc(`<button @click="confirm('x') && go()" />`, 'function go () {}')).join() === 'confirm')
check('detects window.* and alert() in a template', templateGlobals('b.vue', sfc(`<p :title="window.name" @click="alert(1)" />`)).sort().join() === 'alert,window')
check('a function of the script is fine', templateGlobals('c.vue', sfc(`<button @click="remove('x')" />`, `function remove (n: string) { if (confirm(n)) console.log(n) }`)).length === 0)
check('a binding named like a global is fine', templateGlobals('d.vue', sfc(`<button @click="open('x')" />`, `function open (p: string) { console.log(p) }`)).length === 0)
check('a slot prop named like a global is fine', templateGlobals('e.vue', sfc(`<X><template #default="{ close }"><button @click="close()" /></template></X>`)).length === 0)

const files = process.argv.length > 2 ? process.argv.slice(2) : vueFiles(join(panel, 'app'))
for (const f of files) {
  const g = templateGlobals(f, readFileSync(f, 'utf8'))
  check(relative(panel, f).replaceAll('\\', '/'), g.length === 0, `template calls ${g.join(', ')} – move it into a function of the script`)
}
console.log(bad ? `${bad} failed` : 'all ok')
process.exit(bad ? 1 : 0)
