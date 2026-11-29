#!/usr/bin/env node
// Browser part of the update test: the banner shows the available update, "Update & restart" installs it, the page
// follows the panel restart and the new version answers.   node test/update-ui.mjs <base url> <expected id>
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright')
const [BASE, ID] = process.argv.slice(2)
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, colorScheme: 'dark' })
const errors = []
page.on('pageerror', e => errors.push(String(e)))
try {
  await page.goto(BASE + '/', { waitUntil: 'networkidle' })
  await page.getByText(`Update available: ${ID}`).first().waitFor({ timeout: 20000 })
  for (const b of ['Update & restart', 'Details', 'Later', 'Skip this version']) await page.getByRole('button', { name: b }).first().waitFor({ timeout: 5000 })
  console.log('OK   banner with the update and its buttons')
  await page.screenshot({ path: '/tmp/update-banner.png' })
  // the updates page shows it too (commit list)
  await page.goto(BASE + '/updates', { waitUntil: 'networkidle' })
  await page.getByText(`Update available: ${ID}`).first().waitFor({ timeout: 10000 })
  await page.getByText('Bridge plugins').first().waitFor({ timeout: 5000 })
  console.log('OK   updates page')
  await page.screenshot({ path: '/tmp/update-page.png', fullPage: true })
  await page.goto(BASE + '/', { waitUntil: 'networkidle' })
  await page.getByRole('button', { name: 'Update & restart' }).first().click()
  await page.getByText('The panel restarts').first().waitFor({ timeout: 900000 })
  console.log('OK   restart phase shown')
  await page.getByText(`craftdeck ${ID} is running`).first().waitFor({ timeout: 300000 })
  console.log('OK   the page saw the new version')
  await page.waitForTimeout(3000)
  const v = await page.evaluate(async () => (await fetch('/api/v1/system/version', { headers: { 'x-craftdeck-csrf': decodeURIComponent((/(?:^|;\s*)craftdeck_csrf=([^;]+)/.exec(document.cookie) || [])[1] || '') } })).json())
  if (v.id !== ID) throw new Error(`running ${v.id}`)
  if (errors.length) throw new Error('page errors: ' + errors.join(' | '))
  await browser.close()
  process.exit(0)
} catch (e) {
  console.log('FAIL ' + e.message)
  await page.screenshot({ path: '/tmp/update-ui-fail.png' }).catch(() => {})
  await browser.close()
  process.exit(1)
}
