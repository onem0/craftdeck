#!/usr/bin/env node
// Takes the README screenshots (English UI, dark mode, 1440x900 plus one 390x844 mobile shot).
// Personal data on the page is replaced first via SANITIZE (JSON list of [regex, replacement]) so no names, UUIDs, IPs,
// home paths or host names end up in the repository. The host name of the panel machine is replaced automatically
// (HOST_ALIAS, default "node1"). Player names have to be passed in SANITIZE.
//
//   PLAYWRIGHT=… [CHROMIUM=<browser binary>] SANITIZE='[["some-player","Steve"]]' node test/screenshots.mjs [http://127.0.0.1:8421] [docs/screenshots]
//
// Env: SERVER (Paper server for the console/properties/plugin shots, default main), MODULE (default bridge),
//      TEMPLATE (default lobby/clean). The automation shot creates a few demo rules through the API, shows only
//      those and deletes them again afterwards.
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright')
const BASE = (process.argv[2] || 'http://127.0.0.1:8421').replace(/\/$/, '')
const OUT = process.argv[3] || 'docs/screenshots'
const SERVER = process.env.SERVER || 'main'
const MODULE = process.env.MODULE || 'bridge'
const TEMPLATE = process.env.TEMPLATE || 'lobby/clean'
const HOST_ALIAS = process.env.HOST_ALIAS || 'node1'
mkdirSync(OUT, { recursive: true })
const rules = [
  ['[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', '6f1c2e3a-4b5d-4e6f-8a9b-0c1d2e3f4a5b'],
  ['/home/[a-z0-9_-]+', '/home/mc'],
  ['\\b127\\.\\d+\\.\\d+\\.\\d+\\b', '127.0.0.1'],
  ...JSON.parse(process.env.SANITIZE || '[]')
]

/** API call from inside the page (uses the session and the CSRF cookie of the panel). */
const api = (page, method, path, body) => page.evaluate(async ([method, path, body]) => {
  const csrf = decodeURIComponent((/(?:^|;\s*)craftdeck_csrf=([^;]+)/.exec(document.cookie) || [])[1] || '')
  const res = await fetch('/api/v1' + path, { method, headers: { 'x-craftdeck-csrf': csrf, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
  return res.json()
}, [method, path, body])

async function sanitize (page) {
  await page.evaluate((rules) => {
    const res = rules.map(([r, s]) => [new RegExp(r, 'gi'), s])
    const fix = t => res.reduce((a, [r, s]) => a.replace(r, s), t)
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (w.nextNode()) { const n = w.currentNode; const v = fix(n.nodeValue); if (v !== n.nodeValue) n.nodeValue = v }
    for (const el of document.querySelectorAll('input, textarea')) { const v = fix(el.value); if (v !== el.value) el.value = v }
    for (const el of document.querySelectorAll('[title]')) el.setAttribute('title', fix(el.getAttribute('title')))
    for (const el of document.querySelectorAll('[placeholder]')) el.setAttribute('placeholder', fix(el.getAttribute('placeholder')))
  }, rules)
}

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {})
{ // the host name of the panel machine never goes into a screenshot
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  await page.goto(BASE + '/', { waitUntil: 'networkidle' })
  const host = (await api(page, 'GET', '/overview')).host?.hostname
  if (host) rules.push([`\\b${host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, HOST_ALIAS])
  await ctx.close()
}
const ONLY = process.env.SHOTS ? new Set(process.env.SHOTS.split(',')) : null // e.g. SHOTS=update-banner,updates
async function shoot (name, path, { width = 1440, height = 900, wait = 2500, before } = {}) {
  if (ONLY && !ONLY.has(name)) return
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: 'dark', locale: 'en-GB', deviceScaleFactor: width < 600 ? 2 : 1 })
  await ctx.addInitScript(() => localStorage.setItem('craftdeck-lang', 'en'))
  const page = await ctx.newPage()
  try {
    await page.goto(BASE + path, { waitUntil: 'networkidle' })
    await page.waitForTimeout(wait)
    if (before) await before(page)
    await sanitize(page)
    await page.mouse.move(0, height - 1)
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${OUT}/${name}.png` })
    console.log('saved', `${OUT}/${name}.png`)
  } finally {
    await ctx.close()
  }
}

await shoot('dashboard', '/', { before: async (p) => {
  // no update banner on the dashboard shot
  await p.evaluate(() => { for (const el of document.querySelectorAll('.fixed.inset-x-0.top-3')) el.remove() })
} })
// only when an update is available on this node
await shoot('update-banner', '/', { width: 1440, height: 420 })
await shoot('updates', '/updates', { height: 1250 })
await shoot('proxy', '/proxy', { height: 1000 })
await shoot('permissions', '/permissions', { height: 950, before: async (p) => {
  await p.getByRole('tab', { name: 'Groups' }).click()
  await p.getByRole('button', { name: /^moderator/ }).first().click()
  await p.waitForTimeout(1500)
} })
await shoot('cloud', '/cloud')
await shoot('templates', '/cloud', { before: async (p) => {
  await p.getByRole('tab', { name: 'Templates', exact: true }).click()
  await p.locator('span.font-mono', { hasText: new RegExp(`^${TEMPLATE}$`) }).click()
  const file = p.getByRole('button', { name: /^server\.properties/ }).first()
  await file.waitFor({ timeout: 10000 })
  await file.click()
  await p.locator('textarea').waitFor()
  await p.waitForTimeout(500)
} })
await shoot('modules', '/modules')
await shoot('module', `/modules/${MODULE}`)
// console: clear the view first and only show fresh, neutral output
await shoot('server-console', `/servers/${SERVER}?tab=console`, { wait: 3000, before: async (p) => {
  await p.getByRole('button', { name: 'Clear' }).click()
  const input = p.getByPlaceholder('Command (without /) …')
  for (const c of ['list', 'tps', 'mspt']) { await input.fill(c); await input.press('Enter'); await p.waitForTimeout(1200) }
  await p.waitForTimeout(1500)
} })
await shoot('server-properties', `/servers/${SERVER}?tab=properties`)
await shoot('plugins', `/servers/${SERVER}?tab=plugins`, { before: async (p) => {
  await p.getByPlaceholder('Search Modrinth …').fill('chunky')
  await p.getByRole('button', { name: 'Search', exact: true }).click()
  await p.locator('div.rounded.border').filter({ hasText: /^Chunky/ }).first().waitFor({ timeout: 30000 })
  await p.waitForTimeout(2500) // icons
} })
// automation: a few demo rules (removed again afterwards); other rules of the panel are left out of the shot
const demo = [
  { name: 'Nightly restart', enabled: true, catchUp: false, trigger: { type: 'cron', cron: '0 4 * * *' }, actions: [{ type: 'restart', server: SERVER, warnSeconds: 60 }] },
  { name: 'Friday event announcement', enabled: true, catchUp: false, trigger: { type: 'cron', cron: '0 18 * * 5' }, actions: [{ type: 'broadcast', message: 'The weekend build contest starts in one hour!' }] },
  { name: 'Season start', enabled: false, catchUp: true, trigger: { type: 'at', at: new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 11) + '16:00:00.000Z' }, actions: [{ type: 'start', server: SERVER }, { type: 'command', server: SERVER, command: 'say The new season has started!' }] }
]
const ids = []
try {
  await shoot('automation', '/automation', { before: async (p) => {
    for (const r of demo) ids.push((await api(p, 'POST', '/automation', r)).id)
    await p.reload({ waitUntil: 'networkidle' })
    await p.getByText(demo[0].name).first().waitFor()
    await p.evaluate((names) => {
      for (const title of document.querySelectorAll('[data-slot="body"] div.font-semibold')) {
        const name = title.firstChild?.nodeValue?.trim()
        if (name && !names.includes(name)) title.closest('[data-slot="body"]')?.parentElement?.remove()
      }
    }, demo.map(r => r.name))
    await p.waitForTimeout(300)
  } })
} finally {
  if (ids.length) {
    const ctx = await browser.newContext()
    const p = await ctx.newPage()
    await p.goto(BASE + '/automation', { waitUntil: 'networkidle' })
    for (const id of ids) await api(p, 'DELETE', `/automation/${id}`).catch(e => console.error('could not delete demo rule', id, e.message))
    await ctx.close()
  }
}
// the "no proxy" banner of a test panel without a proxy is not part of the picture
await shoot('backups', '/backups?tab=plans', { before: p => p.evaluate(() => { [...document.querySelectorAll('.fixed')].filter(el => /No proxy configured/.test(el.textContent || '')).sort((a, b) => (a.textContent || '').length - (b.textContent || '').length)[0]?.remove() }) })
await shoot('mobile-dashboard', '/', { width: 390, height: 844 })
await browser.close()
