/* Java run latency, the numbers a scripted video (or a student) actually waits on.
 * Not pass/fail: prints a table, plus JSON with MEASURE_JSON=1.
 *
 *   cd app && npm run build && npx vite preview --port 8160 --strictPort --host 127.0.0.1
 *   cd tools/qa && WARSHA_URL=http://127.0.0.1:8160/ CHROME=... node measure-java-latency.mjs
 *
 * Every timing is Run click -> the program's first line of output in the console.
 * Projects are seeded through a #share= link, so a scenario's sources are exact
 * and no template picker is involved. Each cold scenario uses a FRESH profile:
 * nothing in the HTTP cache, nothing in CheerpJ's IndexedDB.
 *
 * SCENARIOS=cold,idle,revisit,ready,classes (the default) picks groups; ROUNDS repeats them.
 *
 *   cold-immediate   fresh profile, page load, Run the moment the editor is up
 *   cold-after-Ns    fresh profile, page load, N s of "typing" (IDLE_MS), edit, Run
 *   second-run       Run again, nothing changed
 *   edit-rerun       change one string literal, Run
 *   (PRELOAD=dump    also prints cjGetRuntimeResources() for jvm.worker.js)
 *   revisit-*        same profile after one earlier visit (HTTP cache + IndexedDB warm):
 *                    a new project, Run at once / after N s of "typing"
 *   ready-run        fresh profile, a 2-class project opened, READY_MS (60 s) of
 *                    idle so all background work is done, then Run unchanged
 *   ready-edit-run   the same page, Main.java edited, Run
 *   classes-1/2/3    warm JVM: a project of 1, 2 or 3 classes (one file each),
 *                    every file edited before the Run so nothing is reusable
 */
import { chromium } from 'playwright-core'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'

const BASE = process.env.WARSHA_URL ?? 'http://127.0.0.1:8160/'
const CHROME = process.env.CHROME ?? '/usr/bin/google-chrome'
const IDLE_MS = Number(process.env.IDLE_MS ?? 15000)
const READY_MS = Number(process.env.READY_MS ?? 60000)
const ROUNDS = Number(process.env.ROUNDS ?? 1)
const QUERY = process.env.QUERY ?? '' // e.g. "?video=1" -- appended to the page URL
const SCENARIOS = new Set((process.env.SCENARIOS ?? 'cold,idle,revisit,ready,classes').split(','))

function shareUrl(name, entry, files) {
  const payload = { v: 1, n: name, e: entry, f: files, d: [] }
  const data = deflateRawSync(Buffer.from(JSON.stringify(payload)), { level: 9 })
    .toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `${BASE}${QUERY}#share=${data}`
}

/** Main + (n-1) helper classes, each in its own file; `tag` changes every literal. */
function project(n, tag) {
  const files = []
  const calls = []
  for (let i = 1; i < n; i++) {
    files.push([`Helper${i}.java`, `import java.util.ArrayList;
import java.util.List;

public class Helper${i} {
    private final List<Integer> values = new ArrayList<>();

    public Helper${i}(int count) {
        for (int i = 0; i < count; i++) values.add(i * ${i});
    }

    public int total() {
        int sum = 0;
        for (int v : values) sum += v;
        return sum;
    }

    public String describe() {
        return "helper${i}-${tag} total=" + total();
    }
}
`])
    calls.push(`        System.out.println(new Helper${i}(5).describe());`)
  }
  files.unshift(['Main.java', `import java.util.Scanner;

public class Main {
    public static void main(String[] args) {
        System.out.println("OUT-${tag}");
${calls.join('\n')}
        int[] marks = {70, 85, 90};
        int sum = 0;
        for (int m : marks) sum += m;
        System.out.printf("avg=%.2f%n", sum / (double) marks.length);
    }
}
`])
  return files
}

const out = (page) => page.evaluate(() => document.querySelector('[aria-label="Program output"]')?.innerText ?? '')
const runBtn = (page) => page.getByRole('button', { name: /^Run \S+\.java$/ })

/** Sets the whole text of the editor's current file through CodeMirror itself (as typing would). */
async function setEditorText(page, text) {
  await page.evaluate((t) => {
    const el = document.querySelector('.cm-content'); const view = el?.cmTile?.root?.view ?? el?.closest('.cm-editor')?.cmView?.view
    if (!view) throw new Error('no CodeMirror view')
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: t } })
  }, text)
}

async function openFile(page, path) {
  await page.locator('[role="tree"] [role="treeitem"]', { hasText: path }).first().click()
  await page.waitForFunction((p) => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.includes(p), path, { timeout: 10000 })
}

/** Click Run, return ms until `marker` is in the program output. */
async function timedRun(page, marker, timeout = 240000) {
  const btn = runBtn(page)
  await btn.waitFor({ timeout: 60000 })
  const t0 = Date.now()
  await btn.click()
  await page.waitForFunction((m) => document.querySelector('[aria-label="Program output"]')?.innerText.includes(m), marker, { timeout, polling: 20 })
  const ms = Date.now() - t0
  // Let the run finish (and the Run/Stop swap guard pass) before the next one.
  await page.waitForFunction(() => { const s = document.querySelector('section[aria-label="Console"]')?.getAttribute('data-state') ?? ''; return !['running','preparing','waiting'].includes(s)}, null, { timeout: 60000 }).catch(() => {})
  await page.waitForTimeout(700)
  return ms
}

async function freshPage() {
  const dir = mkdtempSync(join(tmpdir(), 'warsha-jlat-'))
  const ctx = await chromium.launchPersistentContext(dir, {
    executablePath: CHROME, headless: true, viewport: { width: 1280, height: 800 },
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const page = ctx.pages()[0] ?? (await ctx.newPage())
  return { ctx, page, dir, close: async () => { await ctx.close(); rmSync(dir, { recursive: true, force: true }) } }
}

async function load(page, url) {
  const t0 = Date.now()
  await page.goto(url, { waitUntil: 'load' })
  // A first visit reloads once for coi-serviceworker; anything clicked before that is lost.
  await page.waitForFunction(() => self.crossOriginIsolated === true, null, { timeout: 60000 })
  await page.waitForSelector('.cm-content', { timeout: 90000 })
  // Wait for the share import to land and the entry to be Main.java.
  await page.waitForFunction(() => document.querySelector('.cm-content')?.textContent?.includes('OUT-'), null, { timeout: 60000 })
  return Date.now() - t0
}

/** A scenario group whose browser crashed (an overloaded box) is reported and skipped, not fatal. */
async function guarded(name, body) {
  try {
    await body()
  } catch (error) {
    console.log(`${name}: FAILED (${String(error.message).split('\n')[0]})`)
    add(`${name}-errors`, 1)
  }
}

const results = {}
const add = (k, v) => (results[k] ??= []).push(v)

for (let round = 0; round < ROUNDS; round++) {
  // --- cold, Run immediately -------------------------------------------------
  if (SCENARIOS.has('cold')) await guarded('cold', async () => {
    const s = await freshPage()
    try {
      const loadMs = await load(s.page, shareUrl('lat-cold', 'Main.java', project(1, 'a')))
      add('page-load', loadMs)
      add('cold-immediate', await timedRun(s.page, 'OUT-a'))
      add('second-run', await timedRun(s.page, 'OUT-a'))
      await setEditorText(s.page, project(1, 'b')[0][1])
      add('edit-rerun', await timedRun(s.page, 'OUT-b'))
      await setEditorText(s.page, project(1, 'c')[0][1])
      add('edit-rerun-2', await timedRun(s.page, 'OUT-c'))
    } finally {
      await s.close().catch(() => {})
    }
  })
  // --- cold, after "typing" --------------------------------------------------
  if (SCENARIOS.has('idle')) await guarded('idle', async () => {
    const s = await freshPage()
    try {
      await load(s.page, shareUrl('lat-idle', 'Main.java', project(1, 'a')))
      await s.page.waitForTimeout(IDLE_MS)
      await setEditorText(s.page, project(1, 'typed')[0][1])
      add(`cold-after-${IDLE_MS / 1000}s`, await timedRun(s.page, 'OUT-typed'))
      if (process.env.PRELOAD === 'dump') {
        // jvm.worker.js PRELOAD_RESOURCES: what this boot + compile + run read from CheerpJ's runtime.
        await s.page.waitForTimeout(20000) // the background warm-up, if it still runs
        const worker = s.page.workers().find((w) => /jvm/.test(w.url()))
        console.log('PRELOAD_RESOURCES', await worker.evaluate(() => cjGetRuntimeResources()))
      }
    } finally {
      await s.close().catch(() => {})
    }
  })
  // --- revisit: same profile, so the HTTP cache and CheerpJ's IndexedDB are warm
  // (a student's second visit; a video pipeline that keeps one Chrome profile) ---
  if (SCENARIOS.has('revisit')) await guarded('revisit', async () => {
    const s = await freshPage()
    try {
      await load(s.page, shareUrl('lat-prime', 'Main.java', project(1, 'p')))
      await timedRun(s.page, 'OUT-p')
      await s.page.waitForTimeout(IDLE_MS)
      await load(s.page, shareUrl('lat-revisit', 'Main.java', project(1, 'r')))
      add('revisit-immediate', await timedRun(s.page, 'OUT-r'))
      await load(s.page, shareUrl('lat-revisit-idle', 'Main.java', project(1, 's')))
      await s.page.waitForTimeout(IDLE_MS)
      await setEditorText(s.page, project(1, 't')[0][1])
      add(`revisit-after-${IDLE_MS / 1000}s`, await timedRun(s.page, 'OUT-t'))
    } finally {
      await s.close().catch(() => {})
    }
  })
  // --- ready: open a project and let everything in the background finish
  // (READY_MS), then Run it unchanged, then edit and Run. What a video driver
  // that waits for the engine sees; insensitive to how fast the box boots. ---
  if (SCENARIOS.has('ready')) await guarded('ready', async () => {
    const s = await freshPage()
    try {
      await load(s.page, shareUrl('lat-ready', 'Main.java', project(2, 'g')))
      await s.page.waitForTimeout(READY_MS)
      add('ready-run', await timedRun(s.page, 'OUT-g'))
      await setEditorText(s.page, project(2, 'h')[0][1])
      add('ready-edit-run', await timedRun(s.page, 'OUT-h'))
    } finally {
      await s.close().catch(() => {})
    }
  })
  if (SCENARIOS.has('classes')) await guarded('classes', async () => {
    const s = await freshPage()
    try {
      for (const n of [1, 2, 3]) {
        await load(s.page, shareUrl(`lat-classes-${n}`, 'Main.java', project(n, `n${n}`)))
        await s.page.waitForTimeout(IDLE_MS)
        // warm the JVM with this project once, then measure an edit of every file
        await timedRun(s.page, `OUT-n${n}`)
        const edited = project(n, `m${n}`)
        for (const [path, content] of edited.slice().reverse()) {
          if (n > 1) await openFile(s.page, path)
          await setEditorText(s.page, content)
        }
        add(`classes-${n}`, await timedRun(s.page, `OUT-m${n}`))
      }
    } finally {
      await s.close().catch(() => {})
    }
  })
}

const fmt = (xs) => xs.map((x) => (x / 1000).toFixed(2)).join(', ')
for (const [k, v] of Object.entries(results)) console.log(`${k.padEnd(18)} ${fmt(v)} s`)
if (process.env.MEASURE_JSON) console.log(JSON.stringify(results))
