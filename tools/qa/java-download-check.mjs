/* What Java downloads, and when (runtimes/java/src/jvm.worker.js, "engine
 * downloads"). CheerpJ reads its runtime and our jars in ranges; the worker
 * answers them from whole jars and from pieces kept in Cache Storage. This
 * checks the promises that makes, against real CheerpJ:
 *
 *   revisit   a second visit downloads none of the engine again
 *   compiler  nor the compiler, once the service worker has taken over
 *   ranges    no ranged request ever reaches our own host, which may not support them
 *   resume    a visit cut off mid-download does not start over
 *   dropped   a connection lost mid-download picks up by itself when it returns
 *   flaky     a failed piece is retried, and Java still runs
 *   patched   a runtime changed in place on the CDN drops every piece kept from before
 *   spare     when the WebAssembly compiler cannot be had, the ECJ in the
 *             JVM compiles instead, errors included
 *   offline   after a visit under the service worker, Java runs with no network
 *
 * Serve a built dist first:
 *   cd app && npm run build && npx vite preview --port 8086 --strictPort --host 127.0.0.1
 *   cd tools/qa && CHROME=... node java-download-check.mjs [scenario ...]
 *
 * Scenarios run side by side, each in its own profile. `revisit` also prints the
 * ranges a first Run needed that PREFETCH_RANGES does not list.
 */
import { chromium } from 'playwright-core'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'

const BASE = process.env.WARSHA_URL ?? 'http://127.0.0.1:8086/'
const CHROME = process.env.CHROME ?? '/usr/bin/google-chrome'
const RUN_TIMEOUT = 150_000
const WORKER = readFileSync(new URL('../../runtimes/java/src/jvm.worker.js', import.meta.url), 'utf8')
/** PREFETCH_RANGES' [start, end) pairs for the module image. */
const LISTED = [.../\/lib\/modules`\]: \[([\s\S]*?)\n  \]/.exec(WORKER)[1].matchAll(/\[(\d+), (\d+)\]/g)].map((m) => [Number(m[1]), Number(m[2])])

const results = []
const check = (name, ok, detail = '') => {
  results.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' :: ' + detail : ''}`)
}

const projectUrl = (marker, base) => {
  const source = `import java.util.Scanner;

public class Main {
    public static void main(String[] args) {
        for (int i = 1; i <= 3; i++) System.out.println("${marker} " + new Scanner("" + i).nextInt());
    }
}
`
  const payload = { v: 1, n: marker, e: 'Main.java', f: [['Main.java', source]], d: [] }
  return `${base}#share=${deflateRawSync(Buffer.from(JSON.stringify(payload))).toString('base64url')}`
}

async function visit(dir, { serviceWorkers = 'block' } = {}) {
  const ctx = await chromium.launchPersistentContext(dir, {
    executablePath: CHROME, headless: true, serviceWorkers, args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const page = ctx.pages()[0] ?? (await ctx.newPage())
  const requests = []
  ctx.on('request', (r) => {
    const { range } = r.headers()
    if (range) requests.push({ url: r.url(), range })
  })
  const runtime = () => requests.filter((r) => r.url.endsWith('/lib/modules'))
  return { ctx, page, requests, runtime }
}

async function open(page, marker, base = BASE) {
  await page.goto(projectUrl(marker, base), { waitUntil: 'load' })
  await page.waitForFunction((m) => document.querySelector('.cm-content')?.textContent?.includes(m), marker, { timeout: 60000 })
}

/** Press Run and wait for the program's last line; false if it never comes. */
async function run(page, marker) {
  await page.getByRole('button', { name: /^Run \S+\.java$/ }).click()
  return page
    .waitForFunction((m) => document.querySelector('[aria-label="Program output"]')?.innerText.includes(`${m} 3`), marker, { timeout: RUN_TIMEOUT })
    .then(() => true, () => false)
}

const keptPieces = (page) => page.evaluate(async () => (await (await caches.open('cheerpj-ranges-1')).keys()).map((r) => r.url))

const scenarios = {
  async revisit(dir) {
    const first = await visit(dir)
    await open(first.page, 'FIRST')
    check('revisit: Java runs on a first visit', await run(first.page, 'FIRST'))
    const own = first.requests.filter((r) => r.url.startsWith(BASE))
    check('ranges: no ranged request reaches our own host', own.length === 0, own.map((r) => `${r.url} ${r.range}`).join(', '))
    const seen = new Set()
    const twice = first.runtime().filter((r) => seen.size === seen.add(r.range).size)
    check('revisit: no piece is downloaded twice', twice.length === 0, twice.map((r) => r.range).join(', '))
    const missed = first.runtime().filter((r) => {
      const [a, b] = /=(\d+)-(\d+)/.exec(r.range).slice(1).map(Number)
      return !LISTED.some(([from, to]) => from <= a && b < to)
    })
    console.log(`      ranges PREFETCH_RANGES does not list: ${missed.map((r) => r.range.slice(6)).join(' ') || 'none'}`)
    await first.ctx.close()

    const second = await visit(dir)
    await open(second.page, 'SECOND')
    check('revisit: Java runs on a second visit', await run(second.page, 'SECOND'))
    check('revisit: a second visit downloads none of the runtime', second.runtime().length === 0, second.runtime().map((r) => r.range).join(', '))
    await second.ctx.close()
  },

  async compiler(dir) {
    // As production serves it: with the isolation headers a first visit is not
    // reloaded under the service worker, and on a real network that worker is
    // still installing when Java starts. So the compiler is only in the HTTP cache when
    // the worker is first asked for it. Counted at the server.
    let sent = 0
    const front = createServer(async (req, res) => {
      if (req.url === '/icon-512.png') await new Promise((resolve) => setTimeout(resolve, 8000)) // install waits for it
      const up = httpRequest(new URL(req.url, BASE), { headers: { ...req.headers, host: new URL(BASE).host } }, (r) => {
        res.writeHead(r.statusCode, { ...r.headers, 'cache-control': 'no-cache', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' })
        if (/^\/(ecj\.jar|java-compiler)/.test(req.url)) r.on('data', (chunk) => (sent += chunk.length))
        r.pipe(res)
      })
      up.on('error', () => res.destroy())
      req.pipe(up)
    })
    await new Promise((resolve) => front.listen(0, '127.0.0.1', resolve))
    // `localhost`, where the worker leaves jsDelivr's copy of it alone and asks us.
    const origin = `http://localhost:${front.address().port}/`
    try {
      const downloaded = []
      for (const marker of ['EARLY', 'LATER']) {
        sent = 0
        const { ctx, page } = await visit(dir, { serviceWorkers: 'allow' })
        await open(page, marker, origin)
        check(`compiler: Java runs (${marker.toLowerCase()} visit)`, await run(page, marker))
        downloaded.push(sent)
        await ctx.close()
      }
      check('compiler: a second visit does not download it again', downloaded[0] > 2e6 && downloaded[0] < 3e6 && downloaded[1] < 10_000, `${downloaded.join(' then ')} bytes`)
    } finally {
      front.closeAllConnections()
      front.close()
    }
  },

  async spare(dir) {
    const { ctx, page } = await visit(dir)
    await ctx.route(/java-compiler/, (route) => route.fulfill({ status: 404 }))
    await open(page, 'SPARE')
    check('spare: Java runs without the WebAssembly compiler', await run(page, 'SPARE'))
    await page.locator('.cm-content').click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type('class Broken { int x = "text"; }')
    await page.getByRole('button', { name: /^Run \S+\.java$/ }).click()
    const said = await page
      .waitForFunction(() => /ERROR in Main\.java \(at line 8\)[^]*Type mismatch: cannot convert from String to int/.test(document.querySelector('[aria-label="Program output"]')?.innerText), null, { timeout: 30000 })
      .then(() => true, () => false)
    check('spare: and reports errors the same way', said)
    await ctx.close()
  },

  async resume(dir) {
    const first = await visit(dir)
    let served = 0
    await first.ctx.route('**/lib/modules', (route) => (++served <= 8 ? route.continue() : undefined)) // the rest hang
    await open(first.page, 'CUT')
    for (let i = 0; i < 60 && (await keptPieces(first.page)).length < 8; i++) await first.page.waitForTimeout(500)
    const kept = (await keptPieces(first.page)).filter((u) => u.includes('/lib/modules')).map((u) => new URL(u).searchParams)
    await first.ctx.close()
    check('resume: pieces are kept as they land', kept.length >= 6, `${kept.length} kept`)

    const second = await visit(dir)
    await open(second.page, 'AGAIN')
    check('resume: Java runs after a visit cut off mid-download', await run(second.page, 'AGAIN'))
    const again = kept.filter((k) => second.runtime().some((r) => r.range === `bytes=${k.get('start')}-${k.get('end')}`))
    check('resume: what was kept is not downloaded again', again.length === 0, `${again.length} of ${kept.length}`)
    await second.ctx.close()
  },

  async dropped(dir) {
    const { ctx, page } = await visit(dir)
    let down = false
    let refused = 0
    await ctx.route('**/lib/modules', (route) => {
      if (down) return refused++, route.abort('internetdisconnected')
      return route.continue()
    })
    await open(page, 'DROPPED')
    for (let i = 0; i < 60 && (await keptPieces(page)).length < 3; i++) await page.waitForTimeout(50)
    down = true
    setTimeout(() => (down = false), 20_000) // longer than five quick retries
    check('dropped: Java runs after the connection was gone for 20 s', (await run(page, 'DROPPED')) && refused > 0, `${refused} refused`)
    await ctx.close()
  },

  async flaky(dir) {
    const { ctx, page } = await visit(dir)
    const failed = new Set()
    await ctx.route('**/lib/modules', (route) => {
      const { range } = route.request().headers()
      if (failed.size >= 5 || failed.has(range)) return route.continue()
      failed.add(range)
      return failed.size % 2 ? route.abort('connectionreset') : route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' } })
    })
    await open(page, 'FLAKY')
    check('flaky: Java runs though five pieces failed at first', (await run(page, 'FLAKY')) && failed.size === 5, `${failed.size} failed`)
    await ctx.close()
  },

  async patched(dir) {
    const { ctx, page } = await visit(dir)
    // Pieces of an older runtime: right place, wrong bytes, another Last-Modified.
    await page.goto(BASE)
    await page.evaluate(async () => {
      const cache = await caches.open('cheerpj-ranges-1')
      const q = new URLSearchParams({ start: 0, end: 524287, total: 38145733, modified: 'Mon, 01 Jan 2024 00:00:00 GMT', at: Date.now() })
      await cache.put(`https://cjrtnc.leaningtech.com/4.3/17/lib/modules?${q}`, new Response(new Uint8Array(524288)))
    })
    await open(page, 'PATCHED')
    await run(page, 'PATCHED') // this session may fail: it started on the old bytes
    const stale = (await keptPieces(page)).filter((u) => u.includes('2024'))
    check('patched: pieces of the previous runtime are dropped', stale.length === 0, `${stale.length} left`)
    await open(page, 'HEALED')
    await page.reload()
    check('patched: the next load runs Java', await run(page, 'HEALED'))
    await ctx.close()
  },

  async offline(dir) {
    const { ctx, page } = await visit(dir, { serviceWorkers: 'allow' })
    await page.goto(BASE)
    await page.waitForFunction(() => self.crossOriginIsolated && navigator.serviceWorker.controller, null, { timeout: 60000 })
    await open(page, 'ONLINE')
    check('offline: Java runs under the service worker', await run(page, 'ONLINE'))
    await page.waitForTimeout(2000)
    await ctx.setOffline(true)
    await page.reload()
    await page.waitForSelector('.cm-content', { timeout: 60000 })
    check('offline: Java runs with no network after one visit', await run(page, 'ONLINE'))
    await ctx.close()
  },
}

const wanted = process.argv.slice(2)
await Promise.all(
  Object.entries(scenarios)
    .filter(([name]) => !wanted.length || wanted.includes(name))
    .map(async ([name, scenario]) => {
      const dir = mkdtempSync(join(tmpdir(), `warsha-jdl-${name}-`))
      try {
        await scenario(dir)
      } catch (error) {
        check(`${name}: finished`, false, String(error).split('\n')[0])
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }),
)
const passed = results.filter(Boolean).length
console.log(`\n==== ${passed}/${results.length} checks passed ====`)
process.exit(passed === results.length ? 0 : 1)
