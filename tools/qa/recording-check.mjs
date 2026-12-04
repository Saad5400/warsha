/* Recording mode (`?record=1`) end to end, in Chrome against the REAL Pyodide kernel.
 *
 *   cd app && npx vite --port 8150 --strictPort --host 127.0.0.1
 *   cd tools/qa && WARSHA_URL=http://127.0.0.1:8150/ CHROME=... node recording-check.mjs
 *
 * Drives only `window.__warshaRecorder` (app/src/recording.ts), the way a video
 * script would: load a notebook + CSV without dialogs, boot and warm Python,
 * append cells, type them visibly, run them, scroll, and read the boxes of code
 * lines and output lines. Asserts: the API exists only with the flag; the
 * presentation layout (side bar collapsed, no cell toolbar or insert chips,
 * the code font from `&fontSize=`, steady caret); exactly the cells asked for
 * (no stray cell after a run); typed text arrives verbatim (no auto-indent or
 * auto-closed brackets); a DataFrame's rows come back as output-line rects that
 * sit inside the output; the student's saved font size is untouched.
 * Screenshots at 1280×720 @2x (WARSHA_SHOTS, default tools/qa/screenshots/):
 * recording-*.png, one with the reported rects drawn on top to eyeball them. */
import { chromium } from 'playwright-core'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const URL_ = process.env.WARSHA_URL ?? 'http://127.0.0.1:8150/'
const SHOTS = process.env.WARSHA_SHOTS ?? new URL('./screenshots/', import.meta.url).pathname
const CHROME = process.env.CHROME ?? '/usr/bin/google-chrome'
mkdirSync(SHOTS, { recursive: true })

const results = []
const check = (n, ok, d = '') => {
  results.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ' :: ' + d : ''}`)
}
const J = (x) => JSON.stringify(x)
const inside = (r, box, slack = 1) =>
  r.x >= box.x - slack && r.y >= box.y - slack && r.x + r.width <= box.x + box.width + slack && r.y + r.height <= box.y + box.height + slack

const profile = mkdtempSync(join(tmpdir(), 'warsha-rec-'))
const ctx = await chromium.launchPersistentContext(profile, {
  executablePath: CHROME,
  headless: true,
  viewport: { width: 1280, height: 720 },
  deviceScaleFactor: 2,
})
const page = ctx.pages()[0] ?? (await ctx.newPage())
page.on('pageerror', (e) => console.log('      pageerror: ' + e.message))
await page.routeWebSocket(/./, () => {})

/** The first visit reloads once for cross-origin isolation (coi-serviceworker): wait past it. */
async function open(query) {
  await page.goto(URL_ + query)
  await page.waitForFunction(() => self.crossOriginIsolated && document.querySelector('#root > *'), null, { timeout: 60000 })
}

try {
  /* ---- without the flag: nothing ---- */
  await open('?lang=en')
  const plain = await page.evaluate(() => ({ api: '__warshaRecorder' in window, flag: 'recording' in document.documentElement.dataset }))
  check('no recorder API or layout flag without ?record', !plain.api && !plain.flag, J(plain))
  await page.evaluate(() => localStorage.setItem('warsha.prefs.v1', JSON.stringify({ ...JSON.parse(localStorage.getItem('warsha.prefs.v1') ?? '{}'), fontSize: 14 })))
  const prefsBefore = await page.evaluate(() => localStorage.getItem('warsha.prefs.v1'))

  /* ---- with it ---- */
  await open('?record=1&lang=en&fontSize=22')
  await page.waitForFunction(() => window.__warshaRecorder, null, { timeout: 30000 })
  check('recorder API present with ?record=1', true)
  const opts = await page.evaluate(() => window.__warshaRecorder.options)
  check('options read from the URL', opts.fontSize === 22 && opts.outputFontSize === 20, J(opts))

  const nb = {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: { kernelspec: { name: 'python3', display_name: 'Python 3', language: 'python' } },
    cells: [{ id: 'title', cell_type: 'markdown', metadata: {}, source: '# Lab 3 — Grades\nLoad the scores and look at them.' }],
  }
  const csv = 'name,score,section\nAhmed,91,A\nSara,84,B\nOmar,77,A\nLina,95,B\nYousef,68,A\n'
  const t0 = Date.now()
  const loaded = await page.evaluate(
    ([nbText, csv]) => window.__warshaRecorder.load([{ name: 'lab3.ipynb', content: nbText }, { name: 'scores.csv', content: csv }]),
    [JSON.stringify(nb), csv],
  )
  check('load() opens the imported notebook', loaded.notebook === 'lab3.ipynb', `${J(loaded)} in ${Date.now() - t0}ms`)

  const layout = await page.evaluate(() => {
    const aside = document.querySelector('aside[aria-label]')
    return {
      sidebar: aside ? getComputedStyle(aside).display : 'none',
      tabs: [...document.querySelectorAll('[role="tab"]')].map((t) => t.textContent?.trim()),
      cells: window.__warshaRecorder.cells().length,
      selected: !!document.querySelector('.nb-cell[data-selected]'),
    }
  })
  check('side bar collapsed', layout.sidebar === 'none', J(layout))
  check('the notebook is the only cell source, nothing selected', layout.cells === 1 && !layout.selected, J(layout))

  const t1 = Date.now()
  await page.evaluate(() => window.__warshaRecorder.ready({ warm: 'import pandas' }))
  check('ready() boots Python and warms pandas', true, `${Date.now() - t1}ms`)
  const afterWarm = await page.evaluate(() => window.__warshaRecorder.cells().length)
  check('warm-up adds no cell', afterWarm === 1, `cells=${afterWarm}`)

  await page.mouse.move(1279, 719)
  await page.screenshot({ path: join(SHOTS, 'recording-01-loaded.png') })

  /* ---- a cell, typed and run ---- */
  const code1 = 'import pandas as pd\n\ndf = pd.read_csv("scores.csv")\ndf'
  const id1 = await page.evaluate(() => window.__warshaRecorder.newCodeCell())
  const t2 = Date.now()
  await page.evaluate(([id, text]) => window.__warshaRecorder.type(id, text, { cps: 40 }), [id1, code1])
  const typedMs = Date.now() - t2
  const src1 = await page.evaluate((id) => window.__warshaRecorder.cells().find((c) => c.id === id)?.source, id1)
  check('type() delivers the text verbatim', src1 === code1, J(src1))
  check('type() paces at the asked rate', typedMs >= (code1.length - 1) * 25 * 0.9, `${code1.length} chars in ${typedMs}ms at 40cps`)
  const fontPx = await page.evaluate((id) => getComputedStyle(document.querySelector(`[data-cell-id="${id}"] .cm-content`)).fontSize, id1)
  check('code font follows &fontSize=', fontPx === '22px', fontPx)
  const caret = await page.evaluate(() => {
    const layer = document.querySelector('.cm-focused .cm-cursorLayer')
    return layer ? getComputedStyle(layer).animationName : 'no focused editor'
  })
  check('steady caret (no blink animation)', caret === 'none', caret)
  await page.screenshot({ path: join(SHOTS, 'recording-02-typed.png') })

  const r1 = await page.evaluate((id) => window.__warshaRecorder.run(id), id1)
  check('run() resolves with the outputs', r1.state === 'ok' && r1.executionCount === 1 && r1.outputs.some((o) => o.data?.['text/html']), `state=${r1.state} count=${r1.executionCount} outputs=${r1.outputs.length}`)
  const afterRun = await page.evaluate(() => window.__warshaRecorder.cells().map((c) => c.id))
  check('no stray cell after a run', afterRun.length === 2 && afterRun[1] === id1, J(afterRun))

  const chrome = await page.evaluate(() => {
    const vis = (sel) => [...document.querySelectorAll(sel)].filter((e) => getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().height > 0).length
    return { cellToolbars: vis('.nb-cell [role="toolbar"]'), chips: vis('[data-gap] button'), outMenu: vis('[data-output-menu]'), tooltips: vis('.cm-tooltip') }
  })
  check('no hover/selection chrome in shot', Object.values(chrome).every((n) => n === 0), J(chrome))

  /* ---- rects ---- */
  await page.evaluate(() => window.__warshaRecorder.select(null))
  await page.evaluate((id) => window.__warshaRecorder.scrollTo(id, { align: 'start' }), id1)
  const rects = await page.evaluate((id) => window.__warshaRecorder.rects(id), id1)
  check('rects: one per code line, in order', rects.lines.length === 4 && rects.lines.map((l) => l.n).join() === '1,2,3,4' && rects.lines[2].text.startsWith('df = '), J(rects.lines.map((l) => [l.n, l.text])))
  check('rects: code lines inside the code box', rects.lines.every((l) => inside(l.rect, rects.code) && inside(l.row, rects.code)), J(rects.code))
  check('rects: line ink has width (empty line has none)', rects.lines[0].rect.width > 100 && rects.lines[1].rect.width === 0, J(rects.lines.map((l) => l.rect.width)))
  check('rects: lines stack downwards', rects.lines.every((l, i) => i === 0 || l.rect.y >= rects.lines[i - 1].rect.y + rects.lines[i - 1].rect.height - 1))
  const rows = rects.outputLines.filter((l) => l.kind === 'row')
  check('rects: a DataFrame row per output line (header + 5)', rows.length === 6 && rows[1].text.includes('Ahmed') && rows[5].text.includes('Yousef'), J(rows.map((r) => r.text)))
  check('rects: output rows inside the output box, inside the cell', rows.every((r) => inside(r.rect, rects.output, 2)) && inside(rects.output, rects.cell), J({ output: rects.output, cell: rects.cell }))
  const tableFont = await page.evaluate((id) => {
    const f = document.querySelector(`[data-cell-id="${id}"] iframe`)
    return f ? getComputedStyle(f.contentDocument.querySelector('table')).fontSize : 'none'
  }, id1)
  check('DataFrame text at the recording output size', tableFont === '20px', tableFont)

  // Draw what rects() reported, to eyeball the alignment in the screenshot.
  const highlight = async (boxes) =>
    page.evaluate((boxes) => {
      document.querySelectorAll('[data-qa-hl]').forEach((e) => e.remove())
      for (const [r, color] of boxes) {
        const d = document.createElement('div')
        d.dataset.qaHl = ''
        Object.assign(d.style, { position: 'fixed', left: r.x - 3 + 'px', top: r.y - 2 + 'px', width: r.width + 6 + 'px', height: r.height + 4 + 'px', border: `2px solid ${color}`, borderRadius: '4px', zIndex: 9999, pointerEvents: 'none' })
        document.body.append(d)
      }
    }, boxes)
  await page.screenshot({ path: join(SHOTS, 'recording-03-run.png') })
  await highlight([[rects.lines[2].rect, '#ffcc00'], [rows[4].rect, '#ff4d6d'], [rects.output, '#4dabff']])
  await page.screenshot({ path: join(SHOTS, 'recording-04-rects.png') })
  await highlight([])

  /* ---- a second cell: a printout, its text lines ---- */
  const code2 = 'for s in df.section.unique():\n    print(s, df[df.section == s].score.mean())'
  const id2 = await page.evaluate(() => window.__warshaRecorder.newCodeCell())
  await page.evaluate(([id, text]) => window.__warshaRecorder.type(id, text, { cps: 120 }), [id2, code2])
  const src2 = await page.evaluate((id) => window.__warshaRecorder.cells().find((c) => c.id === id)?.source, id2)
  check('indented line typed verbatim (no doubled indent)', src2 === code2, J(src2))
  const r2 = await page.evaluate((id) => window.__warshaRecorder.run(id), id2)
  check('second run ok, count 2', r2.state === 'ok' && r2.executionCount === 2, `state=${r2.state} count=${r2.executionCount}`)
  await page.evaluate((id) => window.__warshaRecorder.scrollTo(id, { align: 'center', smooth: true }), id2)
  const rects2 = await page.evaluate((id) => window.__warshaRecorder.rects(id), id2)
  const textLines = rects2.outputLines.filter((l) => l.kind === 'text')
  check('rects: one rect per printed line', textLines.length === 2 && textLines[0].text.startsWith('A ') && textLines[1].text.startsWith('B '), J(textLines.map((l) => l.text)))
  const outFont = await page.evaluate((id) => getComputedStyle(document.querySelector(`[data-cell-id="${id}"] .nb-outputs pre`)).fontSize, id2)
  check('printed output at the recording output size', outFont === '20px', outFont)
  check('cells are exactly title + the two asked for', (await page.evaluate(() => window.__warshaRecorder.cells().length)) === 3)
  await page.mouse.move(1279, 719)
  await page.screenshot({ path: join(SHOTS, 'recording-05-print.png') })

  /* ---- a text cell ---- */
  const id3 = await page.evaluate(() => window.__warshaRecorder.newTextCell('## Section averages\nSection **B** scores higher.'))
  await page.evaluate((id) => window.__warshaRecorder.scrollTo(id, { align: 'end' }), id3)
  const md = await page.evaluate((id) => document.querySelector(`[data-cell-id="${id}"] .nb-md h2`)?.textContent, id3)
  check('newTextCell renders markdown', md === 'Section averages', J(md))
  await page.screenshot({ path: join(SHOTS, 'recording-06-text.png') })

  /* ---- nothing persisted ---- */
  const prefsAfter = await page.evaluate(() => JSON.parse(localStorage.getItem('warsha.prefs.v1') ?? '{}').fontSize)
  check("the student's saved font size is untouched", prefsAfter === JSON.parse(prefsBefore ?? '{}').fontSize, `before=${JSON.parse(prefsBefore ?? '{}').fontSize} after=${prefsAfter}`)
  const errors = await page.evaluate(() => window.__warshaErrors ?? [])
  check('no __warshaErrors', errors.length === 0, J(errors))
} catch (e) {
  check('scenario ran to the end', false, String(e?.stack ?? e))
} finally {
  await ctx.close()
  rmSync(profile, { recursive: true, force: true })
}

const failed = results.filter((ok) => !ok).length
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed ? 1 : 0)
