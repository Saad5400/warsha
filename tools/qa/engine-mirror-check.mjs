/* The engine files served from the repository's `engines` branch through jsDelivr
 * (clang in runtimes/clang/src/clang.worker.js, ecj.jar in runtimes/java/src/
 * jvm.worker.js) are a shortcut, never a dependency. For C and Java:
 *
 *   mirror    a first visit uses the mirror and nothing else (not the 111 MB original,
 *             not our own ecj.jar), and a second visit downloads none of it again
 *   blocked   with the mirror unreachable, the program still runs
 *   tampered  bytes that are not the pinned file are refused, and the program still runs
 *
 * Serve a built dist first:
 *   cd app && npm run build && npx vite preview --port 8086 --strictPort --host 127.0.0.1
 *   cd tools/qa && CHROME=... node engine-mirror-check.mjs [c|java ...]
 */
import { chromium } from 'playwright-core'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'

const UPSTREAM = process.env.WARSHA_URL ?? 'http://127.0.0.1:8086/'
const CHROME = process.env.CHROME ?? '/usr/bin/google-chrome'
const MIRROR = /^https:\/\/cdn\.jsdelivr\.net\/gh\/Saad5400\/warsha@[0-9a-f]{40}\//
const PROGRAMS = {
  c: {
    file: 'main.c', original: /^https:\/\/cdn\.wasmer\.io\//,
    source: (m) => `#include <stdio.h>\nint main(void) { printf("${m} %d\\n", 1 + 1); return 0; }\n`,
  },
  java: {
    file: 'Main.java', original: /\/(ecj\.jar|java-compiler(-more)?\.bin)$/,
    source: (m) => `public class Main { public static void main(String[] a) { System.out.println("${m} " + (1 + 1)); } }\n`,
  },
}

// With the isolation headers production sends: C needs them, and without the service
// worker (see visit) a preview server's page would have none.
const front = createServer((req, res) => {
  const up = httpRequest(new URL(req.url, UPSTREAM), { headers: { ...req.headers, host: new URL(UPSTREAM).host } }, (r) => {
    res.writeHead(r.statusCode, { ...r.headers, 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' })
    r.pipe(res)
  })
  up.on('error', () => res.destroy())
  req.pipe(up)
})
await new Promise((resolve) => front.listen(0, '127.0.0.1', resolve))
const BASE = `http://127.0.0.1:${front.address().port}/`

const results = []
const check = (name, ok, detail = '') => {
  results.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' :: ' + detail : ''}`)
}

/** One visit that runs a program. Returns whether it printed, and the requests that left the HTTP cache. */
async function visit(lang, marker, dir, route) {
  const { file, source } = PROGRAMS[lang]
  // Without the service worker: what the browser alone keeps is what a first visit leaves behind.
  const ctx = await chromium.launchPersistentContext(dir, {
    executablePath: CHROME, headless: true, serviceWorkers: 'block', args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  try {
    if (route) await ctx.route(MIRROR, route)
    const network = []
    ctx.on('response', async (response) => {
      const url = response.url()
      if (!MIRROR.test(url) && !PROGRAMS[lang].original.test(url)) return
      const { responseBodySize } = await response.request().sizes().catch(() => ({ responseBodySize: 0 }))
      network.push({ url, bytes: Math.max(0, responseBodySize) }) // a cache hit reports its headers as negative
    })
    const page = ctx.pages()[0] ?? (await ctx.newPage())
    const project = { v: 1, n: marker, e: file, f: [[file, source(marker)]], d: [] }
    await page.goto(`${BASE}#share=${deflateRawSync(Buffer.from(JSON.stringify(project))).toString('base64url')}`, { waitUntil: 'load' })
    await page.waitForFunction((m) => document.querySelector('.cm-content')?.textContent?.includes(m), marker, { timeout: 60000 })
    const started = Date.now()
    await page.getByRole('button', { name: `Run ${file}`, exact: true }).click()
    const ran = await page
      .waitForFunction((m) => document.querySelector('[aria-label="Program output"]')?.innerText.includes(`${m} 2`), marker, { timeout: 120000 })
      .then(() => true, () => false)
    return { ran, network, seconds: (Date.now() - started) / 1000 }
  } finally {
    await ctx.close()
  }
}

const scenarios = {
  async mirror(lang, dir) {
    const first = await visit(lang, 'FIRST', dir)
    check(`${lang} mirror: runs on a first visit`, first.ran, `${first.seconds.toFixed(1)} s`)
    const from = (list, re) => list.filter((r) => re.test(r.url))
    check(`${lang} mirror: it came from the mirror`, from(first.network, MIRROR).length > 0)
    const original = from(first.network, PROGRAMS[lang].original)
    check(`${lang} mirror: the original is not downloaded as well`, original.length === 0, original.map((r) => r.url).join(', '))
    const second = await visit(lang, 'SECOND', dir)
    check(`${lang} mirror: runs on a second visit`, second.ran, `${second.seconds.toFixed(1)} s`)
    const again = second.network.reduce((sum, r) => sum + r.bytes, 0)
    check(`${lang} mirror: a second visit downloads none of it`, again === 0, `${again} bytes`)
  },
  async blocked(lang, dir) {
    let asked = 0
    const { ran, network, seconds } = await visit(lang, 'BLOCKED', dir, (route) => (asked++, route.abort()))
    check(`${lang} blocked: still runs, from the original`, ran && asked > 0 && network.some((r) => PROGRAMS[lang].original.test(r.url)), `${seconds.toFixed(1)} s, ${asked} refused`)
  },
  async tampered(lang, dir) {
    let asked = 0
    const { ran, network, seconds } = await visit(lang, 'TAMPERED', dir, (route) =>
      (asked++, route.fulfill({ status: 200, body: 'not the file', headers: { 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin' } })))
    check(`${lang} tampered: refused, and still runs`, ran && asked > 0 && network.some((r) => PROGRAMS[lang].original.test(r.url)), `${seconds.toFixed(1)} s, ${asked} refused`)
  },
}

const wanted = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(PROGRAMS)
await Promise.all(wanted.flatMap((lang) => Object.entries(scenarios).map(async ([name, scenario]) => {
  const dir = mkdtempSync(join(tmpdir(), 'warsha-mirror-'))
  try {
    await scenario(lang, dir)
  } catch (error) {
    check(`${lang} ${name}: finished`, false, String(error).split('\n')[0])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})))
console.log(`==== ${results.filter(Boolean).length}/${results.length} checks passed ====`)
process.exit(results.every(Boolean) ? 0 : 1)
