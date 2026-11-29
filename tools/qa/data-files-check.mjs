/* Markdown, CSV and JSON files, and matplotlib in a .py program — through the real UI.
 *
 *   cd app && npm run build && npx vite preview --port 8086 --strictPort --host 127.0.0.1
 *   cd tools/qa && WARSHA_URL=http://127.0.0.1:8086/ CHROME=... node data-files-check.mjs
 *
 * Checks what a student sees: syntax colour (computed colour of the painted span), the
 * Problems count, the preview pane's text and table, an inline figure that really decodes
 * as an image, and a saved plot that comes back as an image file. Screenshots land in
 * screenshots/data-*.png for a human look.
 */
import { chromium } from 'playwright-core'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openProject, runToEnd, setEditorText, tally, OUT } from './lib/rw.mjs'

const BASE = (process.env.WARSHA_URL ?? 'http://127.0.0.1:8086/').replace(/\/?$/, '/') + '?lang=en'
const CHROME = process.env.CHROME ?? '/usr/bin/google-chrome'
const SHOTS = process.env.WARSHA_SHOTS ?? join(import.meta.dirname, 'screenshots')
mkdirSync(SHOTS, { recursive: true })
const { check, results } = tally()

const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'warsha-data-')), {
  executablePath: CHROME,
  headless: true,
  viewport: { width: 1400, height: 900 },
})
const page = ctx.pages()[0] ?? (await ctx.newPage())
page.on('pageerror', (e) => console.log('      pageerror: ' + e.message))

const MD = `# Course notes

Some **bold**, some *italic*, and \`inline code\`.

- [x] done
- [ ] todo

| name | score |
|------|------:|
| Sara | 91 |

\`\`\`python
def hello():
    return "hi"
\`\`\`

![chart](img/dot.svg)

[Data](data.csv) and [top](#course-notes)
`
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="18" fill="#c33"/></svg>'
const CSV = 'name,age,city\nSara,21,Riyadh\n"Lee, Ann",9,"Jeddah"\nOmar,30\nZed,100,Abha\n'
const JSON_BAD = '{\n  "name": "warsha"\n  "version": 1,\n}\n'
const PLOT = `import matplotlib.pyplot as plt
print("before")
plt.plot([1, 2, 3], [1, 4, 9])
plt.title("squares")
plt.savefig("plot.png")
plt.show()
print("after")
`

async function openFile(name) {
  await page.getByRole('treeitem', { name: new RegExp('^' + name.replace('.', '\\.')) }).first().click()
  await page.waitForTimeout(600)
}

/** The colour actually painted for the first text node containing `needle` in the editor. */
const paintedColor = (needle) =>
  page.evaluate((n) => {
    const walker = document.createTreeWalker(document.querySelector('.cm-content'), NodeFilter.SHOW_TEXT)
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (t.textContent.includes(n)) return getComputedStyle(t.parentElement).color
    }
    return null
  }, needle)

const problems = () => page.evaluate(() => document.querySelectorAll('.cm-lintRange-error, .cm-lintRange-warning').length)

try {
  await openProject(page, BASE, 'data-files', {
    'main.py': PLOT,
    'notes.md': MD,
    'img/dot.svg': SVG,
    'data.csv': CSV,
    'package.json': JSON_BAD,
    'tsconfig.json': '{\n  // comments are fine here\n  "compilerOptions": {},\n}\n',
  }, 'main.py')

  // ---- Markdown ----
  await openFile('notes.md')
  await page.waitForTimeout(800)
  check('md: heading coloured', (await paintedColor('Course notes')) === 'rgb(86, 156, 214)', await paintedColor('Course notes'))
  check('md: fenced python coloured', (await paintedColor('def')) === 'rgb(86, 156, 214)', await paintedColor('def'))
  const toggle = page.getByRole('button', { name: 'Open Preview to the Side' })
  check('md: preview button present', (await toggle.count()) === 1)
  await toggle.click()
  const preview = page.locator('section.file-preview')
  await preview.waitFor({ timeout: 10000 })
  await page.waitForTimeout(800)
  check('md: preview beside editor', (await page.locator('.cm-content').isVisible()) && (await preview.isVisible()))
  check('md: preview renders heading', (await preview.locator('h1').innerText()) === 'Course notes')
  check('md: preview renders table', (await preview.locator('table td').count()) === 2)
  check('md: preview task list', (await preview.locator('input[type=checkbox], li.task').count()) >= 2)
  const imgOk = await preview.locator('img').evaluate((img) => img.complete && img.naturalWidth > 0 && img.src.startsWith('data:image/svg')).catch(() => false)
  check('md: relative image resolved from the project', imgOk)
  check('md: code block highlighted', (await preview.locator('pre span[class]').count()) > 0)
  // Live update
  await setEditorText(page, MD.replace('Course notes', 'Live title'))
  await page.waitForTimeout(500)
  check('md: preview follows typing', (await preview.locator('h1').innerText()) === 'Live title')
  await page.screenshot({ path: join(SHOTS, 'data-markdown.png') })
  // Link to a project file opens it
  await preview.getByRole('link', { name: 'Data' }).click()
  await page.waitForTimeout(800)
  check('md: link opens project file', (await page.locator('[role=tablist][aria-label="Open files"] [role=tab][aria-selected=true]').innerText()).includes('data.csv'))

  // ---- CSV ----
  check('csv: columns rainbow-coloured', (await paintedColor('age')) === 'rgb(206, 145, 120)' && (await paintedColor('name')) === 'rgb(156, 220, 254)', `${await paintedColor('name')} ${await paintedColor('age')}`)
  await page.waitForTimeout(800)
  check('csv: ragged row warned', (await problems()) === 1, String(await problems()))
  await page.getByRole('button', { name: 'Open Preview to the Side' }).click()
  await preview.waitFor({ timeout: 10000 })
  await page.waitForTimeout(500)
  const cells = await preview.locator('tbody tr').first().locator('td').allInnerTexts()
  check('csv: table preview', cells.join('|') === '2|Sara|21|Riyadh', cells.join('|'))
  check('csv: quoted comma kept in one cell', (await preview.locator('td', { hasText: 'Lee, Ann' }).count()) === 1)
  await preview.getByRole('button', { name: /^age/ }).click()
  const ages = await preview.locator('tbody tr td:nth-child(3)').allInnerTexts()
  check('csv: numeric sort', ages.join(',') === '9,21,30,100', ages.join(','))
  await preview.getByRole('searchbox').fill('abha')
  check('csv: filter', (await preview.locator('tbody tr').count()) === 1)
  await page.screenshot({ path: join(SHOTS, 'data-csv.png') })
  await page.getByRole('button', { name: 'Close Preview' }).click()
  check('csv: preview closes', (await preview.count()) === 0)

  // ---- JSON ----
  await openFile('package.json')
  await page.waitForTimeout(1200)
  check('json: keys coloured', (await paintedColor('"name"')) !== null && (await paintedColor('"name"')) !== 'rgb(212, 212, 212)', await paintedColor('"name"'))
  const msgs = await page.evaluate(() => [...document.querySelectorAll('.cm-lintRange-error')].map((e) => e.textContent))
  check('json: missing comma + trailing comma flagged', msgs.length === 2, JSON.stringify(msgs))
  await page.mouse.move(0, 0)
  await page.locator('.cm-lintRange-error').first().hover()
  await page.waitForTimeout(800)
  const tip = await page.locator('.cm-tooltip-lint, .cm-diagnostic').first().innerText().catch(() => '')
  check('json: VS Code wording', /Expected comma/.test(tip), tip)
  await page.screenshot({ path: join(SHOTS, 'data-json.png') })
  await setEditorText(page, '{"name":"warsha","version":1,"tags":["a","b"]}\n')
  await page.locator('.cm-content').click()
  await page.keyboard.press('Shift+Alt+F')
  await page.waitForTimeout(800)
  const formatted = await page.evaluate(() => document.querySelector('.cm-content').innerText)
  check('json: Format Document', formatted.includes('  "tags": [\n    "a",'), JSON.stringify(formatted.slice(0, 80)))
  await openFile('tsconfig.json')
  await page.waitForTimeout(1200)
  check('jsonc: comments allowed, trailing comma is a warning', (await page.locator('.cm-lintRange-error').count()) === 0 && (await page.locator('.cm-lintRange-warning').count()) === 1)

  // ---- matplotlib in a program ----
  await openFile('main.py')
  const run = await runToEnd(page, { timeout: 300000 })
  check('plot: program finished', run.state === 'ok', run.state + ' ' + run.text.slice(-300))
  const fig = page.locator(`${OUT} figure.console-figure img`)
  const figOk = await fig.first().evaluate((img) => img.complete && img.naturalWidth > 100).catch(() => false)
  check('plot: plt.show() draws an inline figure', figOk)
  const order = await page.evaluate((sel) => {
    const root = document.querySelector(sel)
    const t = root.innerText
    const figTop = root.querySelector('figure')?.getBoundingClientRect().top ?? -1
    const rows = [...root.querySelectorAll('.console-row')]
    const top = (s) => rows.find((r) => r.innerText.trim() === s)?.getBoundingClientRect().top ?? -1
    return { before: top('before'), fig: figTop, after: top('after'), hasText: t.includes('before') && t.includes('after') }
  }, OUT)
  check('plot: figure sits between the prints', order.before < order.fig && order.fig < order.after, JSON.stringify(order))
  check('plot: savefig wrote plot.png', /plot\.png/.test(run.text))
  await page.screenshot({ path: join(SHOTS, 'data-plot.png') })
  await openFile('plot.png')
  const saved = await page.locator('img').filter({ hasNot: page.locator('figure') }).evaluateAll((imgs) =>
    imgs.some((i) => i.src.startsWith('data:image/png') && i.naturalWidth > 100 && !i.closest('figure')))
  check('plot: plot.png opens as an image', saved)
  // Second run: the file goes back to Python as bytes, and no stale figure appears.
  await openFile('main.py')
  await setEditorText(page, 'from PIL import Image\nim = Image.open("plot.png")\nprint("size", im.size[0] > 100)\nimport matplotlib.pyplot as plt\nplt.figure()\nprint("no show")\n')
  const run2 = await runToEnd(page, { timeout: 300000 })
  check('plot: saved image reads back as bytes', /size True/.test(run2.text), run2.text.slice(-300))
  const figs2 = await page.locator(`${OUT} figure.console-figure`).count()
  check('plot: no show() → no figure', figs2 === 0, String(figs2))
} catch (e) {
  check('suite', false, 'threw ' + String(e?.message ?? e).split('\n')[0])
  await page.screenshot({ path: join(SHOTS, 'data-error.png') }).catch(() => {})
}

await ctx.close()
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
