#!/usr/bin/env node
// End-to-end test of the panel (English UI) in a headless browser (Playwright).
//
// Read only: dashboard, cloud (services/tasks/groups/nodes/templates), module list, the server tabs of an existing
// Paper server (console "list", properties, files, Modrinth search).
// Changes and reverts: one module setting at a task scope, a TEST server created through the wizard (started, changed,
// stopped, removed), an automation rule and the optional password. Everything it creates is removed again, also when a
// step fails. Page errors and console errors fail the run.
//
//   PLAYWRIGHT=/path/to/node_modules/playwright CRAFTDECK_HOME=/path/to/test/home node test/panel-e2e.mjs [http://127.0.0.1:8421]
//
// The CLI is used for checks and cleanup; it always talks to BASE (CRAFTDECK_URL is set), its token comes from
// CRAFTDECK_HOME. Run it against a test panel, not against a production network.
// Env: CRAFTDECK_CLI (default: node panel/cli/craftdeck.mjs), TEST_SERVER_ID (cdtest), SERVER (main), MODULE (bridge),
//      MODULE_SCOPE (task:Lobby), MODULE_KEY (messages.fallback), TEMPLATE (lobby/clean), SHOTS (/tmp/cd-e2e),
//      ONLY (regex: run only the matching steps, e.g. ONLY='dashboard|cloud'),
//      KEEP_ARCHIVE=1 (keep the archived directory of the removed test server; by default it is deleted when the panel
//      runs on this machine)
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright')

const BASE = (process.argv[2] || 'http://127.0.0.1:8421').replace(/\/$/, '')
const ID = process.env.TEST_SERVER_ID || 'cdtest'
const SERVER = process.env.SERVER || 'main'
const MODULE = process.env.MODULE || 'bridge'
const MODULE_SCOPE = process.env.MODULE_SCOPE || 'task:Lobby'
const MODULE_KEY = process.env.MODULE_KEY || 'messages.fallback'
const TEMPLATE = process.env.TEMPLATE || 'lobby/clean'
const SHOTS = process.env.SHOTS || '/tmp/cd-e2e'
const PASSWORD = 'e2e-test-password-1'
const START = Date.now()
const RUN = START.toString(36)
const CLI = process.env.CRAFTDECK_CLI ? process.env.CRAFTDECK_CLI.split(' ') : ['node', fileURLToPath(new URL('../panel/cli/craftdeck.mjs', import.meta.url))]

/** Runs the CLI against BASE and returns stdout (throws on a non-zero exit). */
function cli (...args) {
  try {
    return execFileSync(CLI[0], [...CLI.slice(1), ...args], { env: { ...process.env, CRAFTDECK_URL: BASE }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 600000 })
  } catch (e) {
    throw new Error(`cli ${args.join(' ')}: ${(e.stderr || e.message).trim().split('\n').pop()}`)
  }
}
const cliJson = (...args) => JSON.parse(cli(...args, '--json'))
const assert = (ok, msg) => { if (!ok) throw new Error(msg) }

mkdirSync(SHOTS, { recursive: true })
let failures = 0
let page
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY, 'i') : null // run only the steps whose name matches
const step = async (name, fn, always = false) => {
  if (ONLY && !ONLY.test(name) && !always) return
  const t = Date.now()
  try {
    await fn()
    console.log(`OK   ${name} (${Math.round((Date.now() - t) / 1000)} s)`)
  } catch (e) {
    failures++
    console.log(`FAIL ${name}: ${String(e.message || e).split('\n')[0]}`)
    await page?.screenshot({ path: `${SHOTS}/fail-${name.replace(/\W+/g, '_')}.png` }).catch(() => {})
  }
}

// ---------------------------------------------------------------- state for the cleanup
const created = { server: false, rule: false, password: false, module: false }
let moduleBefore // value of MODULE_KEY at MODULE_SCOPE before the test (undefined = not set)
const [scopeKind, scopeId = ''] = MODULE_SCOPE.split(':')
const scopeLabel = { network: 'Whole network', group: 'Group', task: 'Task', service: 'Service' }[scopeKind] + (scopeId ? `: ${scopeId}` : '')
const ruleName = `e2e rule ${RUN}`
const audited = new Set() // audit actions the successful steps must have produced
let auditStart = Infinity // id of the newest audit entry before the run

async function cleanup () {
  const errs = []
  const tryIt = (what, fn) => { try { fn() } catch (e) { errs.push(`${what}: ${e.message}`) } }
  if (created.password) tryIt('password', () => cli('settings', 'password', 'off'))
  if (created.rule) {
    tryIt('rule', () => {
      for (const r of cliJson('rules', 'list').rules) if (r.name === ruleName) cli('rules', 'delete', String(r.id))
    })
  }
  if (created.module) {
    tryIt('module setting', () => {
      const now = cliJson('module', 'get', MODULE, '--scope', MODULE_SCOPE)
      if (JSON.stringify(now[MODULE_KEY]) !== JSON.stringify(moduleBefore)) {
        cli('api', 'PUT', `/modules/${MODULE}/settings`, JSON.stringify({ scope: scopeKind, scopeId, values: { [MODULE_KEY]: moduleBefore ?? null } }))
      }
    })
  }
  if (created.server) {
    tryIt('test server', () => {
      if (cliJson('server', 'list').some(s => s.id === ID)) cli('server', 'remove', ID, '--confirm', ID)
    })
  }
  if (!process.env.KEEP_ARCHIVE) tryIt('archive', removeArchive)
  return errs
}

/** Deletes the archived directory of the test server and the file backups of this run (only for a panel on this machine). */
function removeArchive () {
  const removed = JSON.parse(cli('api', 'GET', `/audit?limit=500&q=${ID}`)).filter(r => r.id > auditStart && r.action === 'server.remove' && r.target === ID)
  for (const r of removed) {
    let log = []
    try { log = JSON.parse(r.details).log || [] } catch {}
    const dest = log.map(l => /archived to (\S+)$/.exec(l)?.[1]).find(Boolean)
    // strict: <home>/archive/servers/<ID>-YYYY-MM-DD-HH-MM-SS
    if (!dest || !existsSync(dest) || basename(dirname(dest)) !== 'servers' || basename(dirname(dirname(dest))) !== 'archive' ||
      !new RegExp(`^${ID}-\\d{4}(-\\d\\d){5}$`).test(basename(dest))) continue
    rmSync(dest, { recursive: true, force: true })
    const backups = join(dirname(dirname(dirname(dest))), 'backups', 'files', ID)
    if (existsSync(backups)) {
      for (const f of readdirSync(backups)) if (statSync(join(backups, f)).mtimeMs >= START) rmSync(join(backups, f), { force: true })
      if (!readdirSync(backups).length) rmSync(backups, { recursive: true, force: true })
    }
  }
}

// ---------------------------------------------------------------- browser
const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, colorScheme: 'dark', locale: 'en-GB' })
page = await ctx.newPage()
page.on('dialog', d => d.accept())
const errors = []
page.on('pageerror', e => errors.push(`pageerror: ${String(e).split('\n')[0]}`))
page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text().split('\n')[0]} (${page.url().replace(BASE, '')})`) })
page.on('response', r => { if (r.url().startsWith(BASE + '/api/') && r.status() >= 400) errors.push(`http ${r.status()} ${r.request().method()} ${r.url().replace(BASE, '')}`) })
const goto = p => page.goto(BASE + p, { waitUntil: 'networkidle' })
const toast = text => page.getByText(text).first().waitFor({ timeout: 20000 })
const tab = name => page.getByRole('tab', { name, exact: true })

try {
  // preconditions
  const servers = cliJson('server', 'list')
  const cloud = cliJson('cloud', 'status')
  assert(!servers.some(s => s.id === ID), `a server "${ID}" already exists – remove it first or set TEST_SERVER_ID`)
  assert(servers.some(s => s.id === SERVER && s.type === 'paper' && s.running), `server "${SERVER}" must exist, be a Paper server and run`)
  auditStart = JSON.parse(cli('api', 'GET', '/audit?limit=1'))[0]?.id ?? 0

  await step('dashboard shows the services and the host values', async () => {
    const st = cliJson('status')
    await goto('/')
    await page.getByText('Services running').waitFor({ timeout: 15000 })
    for (const s of st.servers) await page.getByRole('link', { name: s.name, exact: true }).first().waitFor()
    await page.getByText(`Host · ${st.host.hostname}`, { exact: true }).waitFor()
    for (const label of ['CPU', 'RAM', 'Disk', 'Uptime']) await page.getByText(label, { exact: true }).last().waitFor()
    const body = await page.locator('body').innerText()
    assert((body.match(/\d+(\.\d+)? \/ \d+ GB/g) || []).length >= 2, 'no "used / total GB" values for RAM and disk on the host card')
    assert(/Load \d/.test(body), 'no load average on the host card')
    assert(/Services running\s+\d+ \/ \d+/.test(body), 'no "services running" count')
  })

  await step('cloud: services, tasks, groups, nodes', async () => {
    await goto('/cloud')
    const table = page.locator('table')
    for (const s of cloud.services) await table.getByRole('link', { name: s.id, exact: true }).waitFor({ timeout: 15000 })
    assert(cloud.services.some(s => s.dynamic), 'no dynamic service in the cloud (expected e.g. lobby-1)')
    for (const s of cloud.services.filter(x => x.dynamic)) await table.locator('tr', { hasText: s.id }).getByText('dynamic').waitFor()
    await page.getByText('Recent events').waitFor()

    await tab('Tasks').click()
    for (const tk of cloud.tasks) await page.locator('div.font-semibold', { hasText: new RegExp(`^${tk.name}\\s+${tk.type}`) }).waitFor()
    await page.getByRole('button', { name: 'Start one more' }).nth(cloud.tasks.length - 1).waitFor()

    await tab('Groups').click()
    for (const g of cloud.groups) await page.getByText(g.name, { exact: true }).first().waitFor()
    if (cloud.groups.some(g => g.fallback)) await page.getByText('fallback', { exact: true }).first().waitFor()

    await tab('Nodes').click()
    for (const n of cloud.nodes) {
      const card = page.locator('[data-slot="header"]', { hasText: `(${n.id}, ${n.address})` }).locator('..')
      await card.waitFor()
      assert(await card.locator('input[type="number"]').first().inputValue() === String(n.ramBudgetMb), `RAM budget input of node ${n.id} does not show ${n.ramBudgetMb}`)
    }
  })

  await step(`cloud: template file browser of ${TEMPLATE}`, async () => {
    const files = cliJson('cloud', 'template', 'ls', TEMPLATE).entries
    await goto('/cloud')
    await tab('Templates').click()
    await page.locator('span.font-mono', { hasText: new RegExp(`^${TEMPLATE}$`) }).click()
    await page.locator('span.font-mono.font-semibold', { hasText: TEMPLATE }).waitFor()
    for (const e of files) await page.getByRole('button', { name: e.name }).first().waitFor({ timeout: 15000 })
    const first = files.find(e => e.type === 'file' && e.editable)
    if (first) {
      await page.getByRole('button', { name: first.name }).first().click()
      const ta = page.locator('textarea')
      await ta.waitFor()
      const content = cli('cloud', 'template', 'cat', TEMPLATE, first.path)
      assert((await ta.inputValue()).trim() === content.trim(), `editor content of ${first.path} differs from the template file`)
    }
  })

  await step('module list shows the module', async () => {
    const mod = cliJson('module', 'list').find(m => m.id === MODULE)
    assert(mod, `module "${MODULE}" is not registered`)
    await goto('/modules')
    const card = page.locator('[data-slot="root"]').filter({ has: page.getByRole('link', { name: mod.name, exact: true }) }).filter({ hasText: `${MODULE} ·` }).first()
    await card.waitFor({ timeout: 15000 })
    await card.getByText(`${MODULE} · ${mod.fields} settings`).waitFor()
    await card.getByText(`Runs on: ${mod.services.join(', ') || '–'}`).waitFor()
    await card.getByRole('link', { name: 'Settings' }).click()
    await page.waitForURL(`**/modules/${MODULE}`)
  })

  await step(`module "${MODULE}": change a setting at ${MODULE_SCOPE}, verify with the CLI, reset it`, async () => {
    const mod = cliJson('module', 'show', MODULE)
    const field = mod.descriptor.schema.sections.flatMap(s => s.fields).find(f => f.key === MODULE_KEY)
    assert(field, `module has no field ${MODULE_KEY}`)
    moduleBefore = cliJson('module', 'get', MODULE, '--scope', MODULE_SCOPE)[MODULE_KEY]
    const label = field.label?.en || field.key
    const value = `<green>e2e ${RUN}: you were moved to <server></green>`

    await goto(`/modules/${MODULE}`)
    // the form is generated from the schema: every section and field label is there
    for (const sec of mod.descriptor.schema.sections) {
      await page.getByText(sec.label?.en || sec.id, { exact: true }).first().waitFor({ timeout: 15000 })
      for (const f of sec.fields) await page.getByText(f.label?.en || f.key, { exact: true }).first().waitFor()
    }
    await page.getByRole('combobox').first().click()
    await page.getByRole('option', { name: scopeLabel, exact: true }).click()
    const input = page.getByLabel(label, { exact: true })
    created.module = true
    await input.fill(value)
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await toast('Saved – the services apply it now')
    let stored = cliJson('module', 'get', MODULE, '--scope', MODULE_SCOPE)
    assert(stored[MODULE_KEY] === value, `CLI shows ${JSON.stringify(stored[MODULE_KEY])} instead of the new value`)

    // after a reload the value is shown at that scope, then reset it to the inherited value
    await goto(`/modules/${MODULE}`)
    await page.getByRole('combobox').first().click()
    await page.getByRole('option', { name: scopeLabel, exact: true }).click()
    assert(await page.getByLabel(label, { exact: true }).inputValue() === value, 'stored value not shown after reload')
    // the form field (label + input + reset button) of the edited setting
    const fieldBox = page.locator('[data-slot="root"]').filter({ has: page.locator('label', { hasText: label }) }).filter({ has: page.getByLabel(label, { exact: true }) }).last()
    await fieldBox.getByTitle('Reset to inherited').click()
    await fieldBox.getByText('inherited', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await toast('Saved – the services apply it now')
    stored = cliJson('module', 'get', MODULE, '--scope', MODULE_SCOPE)
    assert(!(MODULE_KEY in stored), `still stored after the reset: ${JSON.stringify(stored[MODULE_KEY])}`)
    if (moduleBefore === undefined) created.module = false
    audited.add('module.settings')
  })

  await step(`server "${SERVER}": console runs "list" and shows the output`, async () => {
    await goto(`/servers/${SERVER}?tab=console`)
    const input = page.getByPlaceholder('Command (without /) …')
    await input.waitFor({ timeout: 15000 })
    await page.getByRole('button', { name: 'Clear' }).click()
    await input.fill('list')
    await input.press('Enter')
    await page.getByText(/There (is|are) \d+ (of a max of \d+ )?players? online/).first().waitFor({ timeout: 20000 })
  })

  await step(`server "${SERVER}": server.properties form and raw view`, async () => {
    await goto(`/servers/${SERVER}?tab=properties`)
    for (const c of ['Network', 'Security', 'Players', 'Gameplay', 'World']) await page.getByText(c, { exact: true }).first().waitFor({ timeout: 15000 })
    await page.locator('code', { hasText: /^server-port$/ }).waitFor()
    await page.getByPlaceholder('Search setting …').fill('motd')
    await page.locator('code', { hasText: /^motd$/ }).waitFor()
    await page.locator('code', { hasText: /^server-port$/ }).waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'Raw' }).click()
    await page.locator('pre', { hasText: 'server-port=' }).waitFor()
  })

  await step(`server "${SERVER}": file browser lists files and opens one`, async () => {
    await goto(`/servers/${SERVER}?tab=files`)
    for (const f of ['server.properties', 'bukkit.yml', 'plugins', 'logs']) await page.getByRole('button', { name: f, exact: false }).first().waitFor({ timeout: 15000 })
    await page.getByRole('button', { name: /^server\.properties/ }).click()
    await page.locator('textarea').waitFor()
    assert(/server-port=/.test(await page.locator('textarea').inputValue()), 'server.properties content not loaded')
    await page.getByRole('button', { name: /^logs$/ }).click()
    await page.getByRole('button', { name: /^latest\.log/ }).waitFor()
  })

  await step(`server "${SERVER}": plugin search on Modrinth`, async () => {
    await goto(`/servers/${SERVER}?tab=plugins`)
    await page.getByText(/Installed \(\d+\)/).waitFor({ timeout: 15000 })
    await page.getByPlaceholder('Search Modrinth …').fill('chunky')
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    const card = page.locator('div.rounded.border').filter({ hasText: /^Chunky/ }).first()
    await card.waitFor({ timeout: 30000 })
    await card.getByRole('button', { name: 'Install' }).waitFor()
  })

  await step(`wizard creates the test server "${ID}"`, async () => {
    await goto('/servers/new')
    await page.getByPlaceholder('survival2').fill(ID)
    await page.getByPlaceholder('Survival 2').fill('craftdeck E2E')
    await page.getByLabel('Max RAM').click()
    await page.getByRole('option', { name: '1G', exact: true }).click()
    await page.getByText('I accept the Minecraft EULA (aka.ms/MinecraftEULA)').click()
    created.server = true
    await page.getByRole('button', { name: 'Create server' }).click()
    await page.waitForURL(`**/servers/${ID}`, { timeout: 900000 })
    const s = cliJson('server', 'info', ID)
    assert(s.name === 'craftdeck E2E' && s.type === 'paper', `unexpected server entry: ${s.name} ${s.type}`)
    audited.add('server.create')
  })

  await step('start the test server', async () => {
    await goto(`/servers/${ID}`)
    await page.getByRole('button', { name: 'Start', exact: true }).first().click()
    await page.getByText('running', { exact: true }).first().waitFor({ timeout: 300000 })
    audited.add('server.start')
  })

  await step('test server: change server.properties (motd) in the form', async () => {
    await goto(`/servers/${ID}?tab=properties`)
    await page.getByPlaceholder('Search setting …').fill('motd')
    const row = page.locator('div.grid').filter({ has: page.locator('code', { hasText: /^motd$/ }) }).first()
    await row.locator('input').fill('craftdeck e2e motd')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await toast('Restart the server for it to take effect.')
    assert(/craftdeck e2e motd/.test(cli('server', 'props', ID, 'motd')), 'motd not written')
    audited.add('server.properties')
  })

  await step('test server: edit a file in the file editor', async () => {
    await goto(`/servers/${ID}?tab=files`)
    await page.getByRole('button', { name: /^bukkit\.yml/ }).click()
    const ta = page.locator('textarea')
    await ta.waitFor()
    await ta.fill((await ta.inputValue()) + '\n# edited by the craftdeck e2e test\n')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await toast('Saved (backup created)')
    assert(cli('file', 'get', ID, 'bukkit.yml').includes('# edited by the craftdeck e2e test'), 'bukkit.yml not written')
    audited.add('file.write')
  })

  await step('test server: install a plugin from Modrinth', async () => {
    await goto(`/servers/${ID}?tab=plugins`)
    await page.getByPlaceholder('Search Modrinth …').fill('chunky')
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    const card = page.locator('div.rounded.border').filter({ hasText: /^Chunky/ }).first()
    await card.waitFor({ timeout: 30000 })
    await card.getByRole('button', { name: 'Install' }).click()
    await page.getByText('Done', { exact: true }).first().waitFor({ timeout: 180000 })
    await page.getByText(/Chunky.*\.jar/).first().waitFor({ timeout: 15000 })
    audited.add('plugin.install')
  })

  await step('test server: console command', async () => {
    await goto(`/servers/${ID}?tab=console`)
    const input = page.getByPlaceholder('Command (without /) …')
    await input.fill(`say hello from the craftdeck e2e test ${RUN}`)
    await input.press('Enter')
    await page.getByText(`hello from the craftdeck e2e test ${RUN}`).first().waitFor({ timeout: 20000 })
    audited.add('server.command')
  })

  await step('automation: create a rule, run it now, delete it', async () => {
    await goto('/automation')
    await page.getByRole('button', { name: 'New rule' }).click()
    const modal = page.getByRole('dialog')
    await modal.getByLabel('Name').fill(ruleName)
    // the only action: console command on the test server
    await modal.getByRole('combobox').nth(1).click()
    await page.getByRole('option', { name: 'Console command', exact: true }).click()
    await modal.getByRole('combobox').nth(2).click()
    await page.getByRole('option', { name: ID, exact: true }).click()
    await modal.getByPlaceholder('say Hello').fill(`say rule ${RUN} fired`)
    created.rule = true
    await modal.getByRole('button', { name: 'Save', exact: true }).click()
    await modal.waitFor({ state: 'detached', timeout: 15000 })
    const card = page.locator('div.flex-wrap').filter({ hasText: ruleName }).filter({ has: page.getByRole('button', { name: 'Run now' }) }).last()
    await card.getByText(`/say rule ${RUN} fired @${ID}`).waitFor()
    await card.getByText('disabled', { exact: true }).waitFor()
    await card.getByRole('button', { name: 'Run now' }).click()
    await card.getByText(/^Result: (\[manual\] )?command: /).waitFor({ timeout: 60000 })
    audited.add('automation.create').add('automation.run')
    await card.locator('button').last().click() // delete (the confirm dialog is accepted)
    await page.getByText(ruleName).waitFor({ state: 'detached', timeout: 15000 })
    created.rule = false
    audited.add('automation.delete')
  })

  await step('optional password: enable, log out, log in, disable', async () => {
    await goto('/settings')
    await page.getByLabel('New password (at least 8 characters)').fill(PASSWORD)
    created.password = true
    await page.getByRole('button', { name: 'Set password' }).click()
    await page.getByText('Password protection enabled').waitFor({ timeout: 15000 })
    await goto('/')
    await page.getByRole('button', { name: 'Log out' }).click()
    await page.waitForURL('**/login')
    await page.locator('input[type="password"]').fill(PASSWORD)
    await page.getByRole('button', { name: 'Log in' }).click()
    await page.waitForURL(BASE + '/')
    await goto('/settings')
    await page.getByRole('button', { name: 'Remove password' }).click()
    await page.getByText(/No password/).waitFor({ timeout: 15000 })
    created.password = false
    audited.add('settings.password.enable').add('auth.login').add('settings.password.disable')
  })

  await step('stop the test server (dialog)', async () => {
    await goto(`/servers/${ID}`)
    await page.getByRole('button', { name: 'Stop', exact: true }).first().click()
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click()
    await page.getByText('stopped', { exact: true }).first().waitFor({ timeout: 240000 })
    audited.add('server.stop')
  })

  await step('remove the test server (archived)', async () => {
    await goto(`/servers/${ID}`)
    await page.getByPlaceholder(ID, { exact: true }).fill(ID)
    await page.getByRole('button', { name: 'Remove server' }).click()
    await page.waitForURL('**/servers', { timeout: 240000 })
    assert(!cliJson('server', 'list').some(s => s.id === ID), 'server still registered')
    created.server = false
    audited.add('server.remove')
  })

  await step('audit log contains the actions of this run', async () => {
    assert(audited.size, 'no audited step ran')
    const fresh = JSON.parse(cli('api', 'GET', '/audit?limit=500')).filter(r => r.id > auditStart)
    const missing = [...audited].filter(a => !fresh.some(r => r.action === a && r.source === 'ui' && r.ok))
    assert(!missing.length, `not in the audit log (source ui): ${missing.join(', ')}`)
    await goto('/audit')
    for (const a of audited) await page.getByText(a, { exact: true }).first().waitFor({ timeout: 10000 })
  })

  await step('no page errors', async () => {
    assert(!errors.length, `${errors.length} error(s): ${[...new Set(errors)].slice(0, 5).join(' | ')}`)
  }, true)
} catch (e) {
  failures++
  console.log(`FAIL ${e.message}`)
} finally {
  const errs = await cleanup()
  for (const e of errs) { failures++; console.log(`FAIL cleanup ${e}`) }
  await browser.close()
}

console.log(failures ? `${failures} FAILED` : 'ALL OK')
process.exit(failures ? 1 : 0)
