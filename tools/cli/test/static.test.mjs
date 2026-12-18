// @ts-check
/** src/static.mjs — the build served as nginx serves it: isolation headers, byte ranges, the SPA fallback. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStaticServer, parseRange } from '../src/static.mjs'

test('Range headers', () => {
  assert.equal(parseRange(undefined, 100), null)
  assert.deepEqual(parseRange('bytes=0-9', 100), { start: 0, end: 9 })
  assert.deepEqual(parseRange('bytes=90-', 100), { start: 90, end: 99 })
  assert.deepEqual(parseRange('bytes=-10', 100), { start: 90, end: 99 })
  assert.deepEqual(parseRange('bytes=95-200', 100), { start: 95, end: 99 })
  assert.equal(parseRange('bytes=100-', 100), 'unsatisfiable')
  assert.equal(parseRange('bytes=5-2', 100), 'unsatisfiable')
  assert.equal(parseRange('bytes=0-1,5-6', 100), null)
  assert.equal(parseRange('items=0-1', 100), null)
})

test('the server: isolation headers, 206 ranges, SPA fallback, 404 for a missing file, no way out of the root', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'warsha-cli-static-'))
  mkdirSync(join(root, 'assets'))
  writeFileSync(join(root, 'index.html'), '<!doctype html>app')
  writeFileSync(join(root, 'ecj.jar'), Buffer.from('0123456789'))
  writeFileSync(join(root, 'assets', 'a.js'), 'x')
  const server = createStaticServer(root)
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)))
  t.after(() => server.close())
  const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`

  let r = await fetch(`${base}/ecj.jar`, { headers: { Range: 'bytes=2-4' } })
  assert.equal(r.status, 206)
  assert.equal(r.headers.get('content-range'), 'bytes 2-4/10')
  assert.equal(await r.text(), '234')
  assert.equal(r.headers.get('cross-origin-opener-policy'), 'same-origin')
  assert.equal(r.headers.get('cross-origin-embedder-policy'), 'require-corp')
  assert.equal(r.headers.get('content-type'), 'application/java-archive')

  r = await fetch(`${base}/ecj.jar`, { headers: { Range: 'bytes=50-' } })
  assert.equal(r.status, 416)
  r = await fetch(`${base}/ecj.jar`)
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('accept-ranges'), 'bytes')
  assert.equal(r.headers.get('cache-control'), 'no-cache')

  r = await fetch(`${base}/assets/a.js`)
  assert.equal(r.headers.get('cache-control'), 'public, max-age=31536000, immutable')
  assert.match(String(r.headers.get('content-type')), /javascript/)

  r = await fetch(`${base}/?video=1`)
  assert.equal(await r.text(), '<!doctype html>app')
  r = await fetch(`${base}/some/route`)
  assert.equal(r.status, 200)
  assert.equal(await r.text(), '<!doctype html>app')
  r = await fetch(`${base}/missing.js`)
  assert.equal(r.status, 404)
  // However a client spells it, a path never leaves the root: at worst it is a route of the app.
  for (const p of ['/%2e%2e/%2e%2e/etc/passwd', '/..%2f..%2fetc%2fpasswd', '/assets/..%5c..%5cindex.html']) {
    r = await fetch(`${base}${p}`)
    assert.ok(r.status === 403 || r.status === 404 || (await r.text()) === '<!doctype html>app', p)
  }
})
