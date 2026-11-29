#!/usr/bin/env node
// Browser part: a network without a proxy shows the "No proxy configured" banner; its button opens the setup dialog,
// which (after the EULA) creates and starts the default proxy.   node test/noproxy-ui.mjs <base url>
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright')
const BASE = process.argv[2]
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, colorScheme: 'dark' })
const errors = []
page.on('pageerror', e => errors.push(String(e)))
try {
  await page.goto(BASE + '/', { waitUntil: 'networkidle' })
  await page.getByText('No proxy configured').first().waitFor({ timeout: 30000 })
  await page.screenshot({ path: '/tmp/noproxy-banner.png' })
  console.log('OK   banner "No proxy configured"')
  await page.getByRole('button', { name: 'Create the default proxy' }).click()
  await page.getByText('Set up your network').first().waitFor({ timeout: 10000 })
  await page.getByText('I accept the Minecraft EULA').click()
  await page.screenshot({ path: '/tmp/setup-dialog.png' })
  await page.getByRole('button', { name: 'Set up' }).click()
  await page.getByText('Your network is ready').first().waitFor({ timeout: 300000 })
  console.log('OK   setup dialog finished')
  await page.screenshot({ path: '/tmp/setup-done.png' })
  if (errors.length) throw new Error('page errors: ' + errors.join(' | '))
  await browser.close()
  process.exit(0)
} catch (e) {
  console.log('FAIL ' + e.message)
  await page.screenshot({ path: '/tmp/noproxy-fail.png' }).catch(() => {})
  await browser.close()
  process.exit(1)
}
