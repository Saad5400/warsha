/* Video mode (`?video=1`, app/src/videoMode.ts) against a served app.
 *
 * Two halves, both in one fresh Chrome profile:
 *   1. a STUDENT tab (no ?video): nothing of video mode exists, nothing is hidden, the Java
 *      pre-warm still happens, and a Java and a Python starter still run as before;
 *   2. a VIDEO tab (?video=1): window.__warshaVideo loads a project, runs it for real, and
 *      puts the IDE into a given state (show) with the boxes the caller asked for; a
 *      picture-taking tab (?video=1&nowarm=1) starts no JVM.
 *
 *   WARSHA_URL=http://127.0.0.1:8152/ CHROME=… node video-mode-check.mjs
 */
import { chromium } from 'playwright-core'
import { seedStarter } from './lib/seed.mjs'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const URL_ = process.env.WARSHA_URL ?? 'http://127.0.0.1:8086/'
const SHOTS = process.env.WARSHA_SHOTS ?? fileURLToPath(new URL('./screenshots', import.meta.url))
mkdirSync(SHOTS, { recursive: true })
const profile = mkdtempSync(join(tmpdir(), 'warsha-video-'))

const results = []
const pass = (n, d = '') => { results.push(['PASS', n, d]); console.log(`PASS  ${n}${d ? ' :: ' + d : ''}`) }
const fail = (n, d = '') => { results.push(['FAIL', n, d]); console.log(`FAIL  ${n}${d ? ' :: ' + d : ''}`) }
const check = (n, ok, d = '') => (ok ? pass(n, d) : fail(n, d))

const ctx = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.CHROME ?? '/usr/bin/google-chrome',
  headless: true,
  viewport: { width: 1280, height: 860 },
  deviceScaleFactor: 1,
})
const errors = []
const watch = (page) => {
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
}
// The JVM's first request: the pre-warm (or a Run) loads ECJ's jar.
const jvmRequests = (page) => {
  const seen = []
  page.on('request', (r) => { if (/ecj\.jar|warsha-jvm\.worker|cheerpj/i.test(r.url())) seen.push(r.url()) })
  return seen
}
const output = (page) => page.locator('section.console-panel .console-transcript').innerText()
const runBtn = (page) => page.getByRole('button', { name: /^Run\b(?! and Debug)/ })
// Run state lives in the status bar's `.status-remote` block (idle/preparing/running/waiting/ok/failed/stopped).
const state = (page) => page.locator('footer[aria-label="Status bar"] .status-remote').getAttribute('data-state')
const waitState = (page, want, t = 180000) => page.waitForFunction(
  (w) => w.includes(document.querySelector('footer[aria-label="Status bar"] .status-remote')?.getAttribute('data-state')), want, { timeout: t })

/** As a student: type at the end of the file, Run, answer the program's question, read the console. */
async function studentRun(page, comment, answer) {
  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(comment)
  await runBtn(page).first().click()
  await waitState(page, ['waiting', 'ok', 'failed'])
  if ((await state(page)) === 'waiting') {
    await page.locator('section.console-panel .stdin-input').fill(answer)
    await page.keyboard.press('Enter')
  }
  await waitState(page, ['ok', 'failed', 'stopped'])
  return { state: await state(page), out: await output(page), saved: !(await page.locator('.dot-dirty:visible').count()) }
}

// ------------------------------------------------------------------ 1. student tab
{
  const page = ctx.pages()[0] ?? (await ctx.newPage())
  watch(page)
  const jvm = jvmRequests(page)
  await page.goto(URL_)
  await seedStarter(page, { lang: 'Java', name: 'Java basics' })
  check('student: no window.__warshaVideo', await page.evaluate(() => window.__warshaVideo === undefined))
  check('student: no html[data-video] flag', await page.evaluate(() => !document.documentElement.hasAttribute('data-video')))
  check('student: no video stylesheet', await page.evaluate(() => ![...document.querySelectorAll('style')].some((s) => s.textContent.includes('data-video'))))
  for (const [sel, what] of [['footer[aria-label="Status bar"]', 'status bar'], ['.cm-content', 'editor'], ['section.console-panel, .console-header', 'console / run bar']])
    check(`student: the ${what} is shown`, await page.locator(sel).first().isVisible().catch(() => false))
  // Java pre-warm: the JVM starts loading on its own shortly after the editor opens (App.tsx, 600 ms).
  await page.waitForTimeout(4000)
  check('student: Java is pre-warmed before any Run', jvm.length > 0, jvm[0] ?? 'no JVM request')
  const java = await studentRun(page, '\n// edited by a student\n', 'Ada')
  check('student: a Java starter types, runs and reads stdin', java.state === 'ok' && /Hello, Ada!/.test(java.out), java.out.split('\n').slice(-1)[0])
  check('student: Run saved the typed edit (no unsaved dot)', java.saved)
  await page.screenshot({ path: `${SHOTS}/video-student-java.png` })

  await page.goto(URL_)
  await seedStarter(page, { lang: 'Python', name: 'Python basics' })
  const py = await studentRun(page, '\n# edited by a student\n', 'Ada')
  check('student: a Python starter types, runs and reads stdin', py.state === 'ok' && /Ada/.test(py.out), py.out.split('\n').slice(-1)[0])
  check('student: still no video mode after a reload', await page.evaluate(() => window.__warshaVideo === undefined && !document.documentElement.hasAttribute('data-video')))
  await page.screenshot({ path: `${SHOTS}/video-student-python.png` })
  await page.close()
}

// ------------------------------------------------------------------ 2. video tab
const LAB = `public class LabGroups {
    public static void main(String[] args) {
        int totalStudents = 29;
        final int GROUPS = 4;
        System.out.println("Whole students per group: " + totalStudents / GROUPS);
        System.out.println("Exact average: " + (double) totalStudents / GROUPS);
    }
}
`
{
  const page = await ctx.newPage()
  watch(page)
  await page.goto(URL_ + '?video=1')
  await page.waitForFunction(() => window.__warshaVideo && self.crossOriginIsolated, null, { timeout: 90000 })
  check('video: window.__warshaVideo and html[data-video]', await page.evaluate(() => document.documentElement.hasAttribute('data-video')))
  await page.evaluate((c) => window.__warshaVideo.load([{ name: 'LabGroups.java', content: c }], { entry: 'LabGroups.java' }), LAB)
  check('video: load() leaves no notice on screen (the import toast is closed)', await page.evaluate(() => !document.querySelector('[role="status"] > [data-kind]')))
  const res = await page.evaluate(() => window.__warshaVideo.run())
  check('video: run() is a real run', res.status === 'ok' && res.exitCode === 0 && /Exact average: 7\.25/.test(res.text), `${res.status} exit ${res.exitCode} in ${res.wallMs} ms`)
  check('video: run() reports tests (null outside a test class)', 'tests' in res && (res.tests === null || typeof res.tests === 'object'))
  const shown = await page.evaluate((c) => window.__warshaVideo.show({
    doc: c.slice(0, 120), savedDoc: c, caret: 120, caretOn: true, top: 0,
    console: { segments: [{ kind: 'out', text: 'Whole students per group: 7' }], status: 'ok', exitCode: 0, durationMs: 200 },
    ranges: [{ id: 'm', from: c.indexOf('totalStudents'), to: c.indexOf('totalStudents') + 13 }],
    outTexts: [{ id: 'o', text: 'group: 7' }],
  }), LAB)
  check('video: show() puts the text in the editor', await page.evaluate((n) => document.querySelector('.cm-content').innerText.replace(/\s+/g, ' ').includes(n), 'int totalStudents = 29;'))
  check('video: show() returns the boxes asked for', shown.ranges.m?.length === 1 && shown.outTexts.o?.length === 1 && shown.font > 10, JSON.stringify({ m: shown.ranges.m, o: shown.outTexts.o, font: shown.font }))
  check('video: the tab shows unsaved (doc differs from savedDoc)', await page.locator('.dot-dirty:visible').first().waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false))
  check('video: no UI hidden (status bar and activity bar shown)', await page.locator('footer[aria-label="Status bar"]').isVisible() && await page.locator('nav, [role="toolbar"]').first().isVisible())
  // A second load() is a project switch, which clears the console: the same show() must set it again.
  await page.evaluate((c) => window.__warshaVideo.load([{ name: 'LabGroups.java', content: c }], { entry: 'LabGroups.java' }), LAB)
  await page.evaluate((c) => window.__warshaVideo.show({
    doc: c, savedDoc: c, caret: null, top: 0,
    console: { segments: [{ kind: 'out', text: 'Whole students per group: 7' }], status: 'ok', exitCode: 0, durationMs: 200 },
  }), LAB)
  check('video: after another load(), the same show() sets the console again', /Whole students per group: 7/.test(await output(page)))
  await page.screenshot({ path: `${SHOTS}/video-show.png` })
  await page.close()
}
{
  const page = await ctx.newPage()
  watch(page)
  const jvm = jvmRequests(page)
  await page.goto(URL_ + '?video=1&nowarm=1')
  await page.waitForFunction(() => window.__warshaVideo, null, { timeout: 90000 })
  await page.evaluate((c) => window.__warshaVideo.load([{ name: 'LabGroups.java', content: c }], { entry: 'LabGroups.java' }), LAB)
  await page.waitForTimeout(4000)
  check('video: a nowarm tab starts no JVM', jvm.length === 0, jvm[0] ?? '')
  await page.close()
}

check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '))
await ctx.close()
const failed = results.filter((r) => r[0] === 'FAIL').length
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed ? 1 : 0)
