#!/usr/bin/env node
// A tiny stand-in for the GitHub releases API (tests only, 127.0.0.1): one release with the files in <dir>/assets.
//   node test/fake-github.mjs <port> <dir> <version>
import { createServer } from 'node:http'
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const [port, dir, version] = process.argv.slice(2)
const assets = () => readdirSync(join(dir, 'assets')).filter(f => f === 'SHA256SUMS' || f.endsWith('.tar.gz') || f.endsWith('.jar'))
  .map((name, i) => ({ id: i + 1, name, size: statSync(join(dir, 'assets', name)).size, browser_download_url: `http://127.0.0.1:${port}/download/${name}` }))
const release = () => ({ tag_name: `v${version}`, name: `craftdeck ${version}`, draft: false, prerelease: false, published_at: new Date().toISOString(), body: `Test release ${version}\n\n- fake release notes`, assets: assets() })

createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  if (/^\/repos\/[\w.-]+\/[\w.-]+\/releases$/.test(url.pathname)) return json(res, [release()])
  if (/^\/repos\/[\w.-]+\/[\w.-]+\/releases\/tags\/[\w.+-]+$/.test(url.pathname)) return url.pathname.endsWith(`/v${version}`) ? json(res, release()) : json(res, { message: 'Not Found' }, 404)
  const m = /^\/download\/([\w.+-]+)$/.exec(url.pathname)
  if (m && existsSync(join(dir, 'assets', m[1]))) {
    res.writeHead(200, { 'content-type': 'application/octet-stream' })
    return createReadStream(join(dir, 'assets', m[1])).pipe(res)
  }
  json(res, { message: 'Not Found' }, 404)
}).listen(Number(port), '127.0.0.1', () => console.log(`fake GitHub on 127.0.0.1:${port}`))

function json (res, body, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}
