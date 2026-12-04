/**
 * Recording mode — `?record=1`: a presentation layout and a script API for recording
 * teaching videos (tools/qa/recording-check.mjs, tools/qa/README.md "Recording mode").
 *
 * Opt-in and inert otherwise: nothing here runs, and `window.__warshaRecorder` does not
 * exist, unless the URL asks for it. Not persisted — like `?lang=`, the flag is a fact
 * about this visit, and nothing it changes (font size, line numbers, the collapsed side
 * bar) is written to the student's preferences.
 *
 * The layout half is CSS keyed on `html[data-recording]` (index.css) plus a few initial
 * values the shell reads from `recording`. The API half is `window.__warshaRecorder`: the
 * shell registers how to load a project, the open notebook view registers itself, and
 * every call goes through those two seams — never through clicks, so a script cannot
 * leave a stray cell, a menu or a hover state behind.
 */
import { kernelFor } from './runtime/index'
import { transformCell } from './notebook/magics'
import type { NotebookDocument } from './notebook/document'
import type { LazyCellEditor } from './components/notebook/CellView'
import type { NbOutput } from './notebook/nbformat'
import type { CellRunState } from './notebook/session'

export interface RecordingOptions {
  /** Code font size, CSS px (`&fontSize=`, default 20). */
  fontSize: number
  /** Output text size, CSS px — 90% of the code's. */
  outputFontSize: number
  /** Line numbers in code cells (`&lineNumbers=1`); null keeps the student's own setting. */
  lineNumbers: boolean | null
}

function fromUrl(): RecordingOptions | null {
  try {
    const q = new URLSearchParams(location.search)
    const flag = q.get('record')
    if (flag === null || flag === '0' || flag === 'false') return null
    const asked = Number(q.get('fontSize'))
    const fontSize = Number.isFinite(asked) && asked >= 10 && asked <= 48 ? Math.round(asked) : 20
    const ln = q.get('lineNumbers')
    return { fontSize, outputFontSize: Math.round(fontSize * 0.9), lineNumbers: ln === null ? null : ln === '1' || ln === 'true' }
  } catch {
    return null
  }
}

/** Null unless this visit is a recording. */
export const recording: RecordingOptions | null = typeof window === 'undefined' ? null : fromUrl()

/* ------------------------------------------------------------------ public API types */

/** A box in CSS px, relative to the viewport (what a Playwright screenshot of the page shows). */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface CodeLineRect {
  /** 1-based line number in the cell. */
  n: number
  text: string
  /** The line's ink: from its first to its last character (zero width on an empty line). */
  rect: Rect
  /** The whole editor row the line sits in, full width. */
  row: Rect
}

export interface OutputLineRect {
  /** A text line of a stream/plain output, a table row of an HTML output (a DataFrame),
   *  or one block (an image, a paragraph). */
  kind: 'text' | 'row' | 'block'
  text: string
  rect: Rect
}

export interface CellRects {
  cell: Rect
  /** The code box (null for a rendered text cell). */
  code: Rect | null
  lines: CodeLineRect[]
  /** The whole output area (null when the cell has none). */
  output: Rect | null
  outputLines: OutputLineRect[]
}

export interface RunResult {
  state: CellRunState | 'idle'
  executionCount: number | null
  /** nbformat output objects, as they will be saved in the .ipynb. */
  outputs: NbOutput[]
}

export interface RecorderFile {
  /** Project-relative path ("lab.ipynb", "data/scores.csv"). */
  name: string
  content: string | Uint8Array | ArrayBuffer | Blob
}

export interface WarshaRecorder {
  readonly options: RecordingOptions
  /** Create a new project from these files (a notebook and its data) and open its notebook —
   *  New project ▸ Import, without the dialogs. Resolves with the notebook's path once its view is up. */
  load(files: RecorderFile[], opts?: { name?: string }): Promise<{ notebook: string }>
  /** Resolves once a notebook is open and Python has booted. `warm` runs code first in a
   *  throwaway namespace (e.g. "import pandas"), so the first recorded cell does not sit on a
   *  package download; it touches no cell and no execution count. */
  ready(opts?: { warm?: string; timeoutMs?: number }): Promise<void>
  /** The open notebook's cells, in order. */
  cells(): { id: string; type: 'code' | 'markdown' | 'raw'; source: string }[]
  /** Append a code cell (or insert it after `after`); returns its id. Nothing else is created. */
  newCodeCell(source?: string, opts?: { after?: string }): Promise<string>
  /** Append a text (markdown) cell, shown rendered; returns its id. */
  newTextCell(source: string, opts?: { after?: string }): Promise<string>
  /** Type `text` into a cell visibly, one character at a time at `cps` characters per second
   *  (default 14), at the end of what is there. Exactly `text` arrives: no auto-indent, no
   *  auto-closed brackets, no completion popup. Resolves when the last character is in. */
  type(cellId: string, text: string, opts?: { cps?: number }): Promise<void>
  /** Run one cell — no new cell after it, unlike Shift+Enter. Resolves when it has finished
   *  and its outputs (DataFrame frames included) have painted. */
  run(cellId: string, opts?: { timeoutMs?: number }): Promise<RunResult>
  /** Scroll a cell into view; resolves once the scroll has settled. */
  scrollTo(cellId: string, opts?: { align?: 'start' | 'center' | 'end' | 'nearest'; smooth?: boolean }): Promise<void>
  /** Boxes of a cell, its code lines and its output lines, for drawing highlights. */
  rects(cellId: string): Promise<CellRects>
  /** Select a cell (the selected rail), or none; blurs any editor so no caret shows. */
  select(cellId: string | null): Promise<void>
}

/* ------------------------------------------------------------------ seams */

/** What the open notebook view hands the recorder (components/notebook/NotebookView.tsx). */
export interface RecorderNotebook {
  path: string
  doc: NotebookDocument
  scroller(): HTMLElement | null
  editor(id: string): LazyCellEditor | undefined
  /** Insert a new cell at `index` holding `source`, select it (not editing); returns its id. */
  insert(index: number, type: 'code' | 'markdown', source: string): string
  select(id: string | null): void
}

/** What the shell hands the recorder (App.tsx). */
export interface RecorderShell {
  importProject(name: string, files: File[]): Promise<void>
}

let shell: RecorderShell | null = null
let notebook: RecorderNotebook | null = null
const waiters = new Set<() => void>()
const wake = () => {
  for (const fn of [...waiters]) fn()
}

export function registerRecorderShell(s: RecorderShell | null) {
  if (!recording) return
  shell = s
  wake()
}

export function registerRecorderNotebook(n: RecorderNotebook) {
  if (!recording) return () => {}
  notebook = n
  wake()
  return () => {
    if (notebook === n) notebook = null
  }
}

/* ------------------------------------------------------------------ helpers */

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()))
const frames = async (n: number) => {
  for (let i = 0; i < n; i++) await frame()
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** Resolve once `test` returns a value; re-checked on every seam change and every frame. */
function until<T>(test: () => T | null | undefined | false, timeoutMs: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false
    const finish = (fn: () => void) => {
      if (done) return
      done = true
      waiters.delete(check)
      clearTimeout(timer)
      fn()
    }
    const check = () => {
      if (done) return
      let v: T | null | undefined | false
      try {
        v = test()
      } catch (e) {
        return finish(() => reject(e))
      }
      if (v) return finish(() => resolve(v as T))
      requestAnimationFrame(check)
    }
    const timer = setTimeout(() => finish(() => reject(new Error(`warshaRecorder: timed out waiting for ${what}`))), timeoutMs)
    waiters.add(check)
    check()
  })
}

const openNotebook = () => until(() => notebook, 60_000, 'an open notebook')

const toRect = (r: DOMRect | { left: number; top: number; width: number; height: number }, dx = 0, dy = 0): Rect => ({
  x: Math.round((r.left + dx) * 100) / 100,
  y: Math.round((r.top + dy) * 100) / 100,
  width: Math.round(r.width * 100) / 100,
  height: Math.round(r.height * 100) / 100,
})

function cellElement(nb: RecorderNotebook, id: string): HTMLElement {
  const el = nb.scroller()?.querySelector<HTMLElement>(`[data-cell-id="${CSS.escape(id)}"]`)
  if (!el) throw new Error(`warshaRecorder: no cell ${id}`)
  return el
}

function cellModel(nb: RecorderNotebook, id: string) {
  const cell = nb.doc.get().model?.cells.find((c) => c.id === id)
  if (!cell) throw new Error(`warshaRecorder: no cell ${id}`)
  return cell
}

/** Text lines of a <pre>: one rect per logical line (a wrapped line's rect covers all its rows). */
function preLines(pre: HTMLElement, dx: number, dy: number, out: OutputLineRect[]) {
  const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT)
  const doc = pre.ownerDocument
  let range: Range | null = null
  let text = ''
  const close = () => {
    if (range && text.trim()) {
      const r = range.getBoundingClientRect()
      if (r.width || r.height) out.push({ kind: 'text', text, rect: toRect(r, dx, dy) })
    }
    range = null
    text = ''
  }
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const s = node.data
    let from = 0
    for (;;) {
      const nl = s.indexOf('\n', from)
      const to = nl < 0 ? s.length : nl
      if (to > from) {
        if (!range) {
          range = doc.createRange()
          range.setStart(node, from)
        }
        range.setEnd(node, to)
        text += s.slice(from, to)
      }
      if (nl < 0) break
      close()
      from = nl + 1
    }
  }
  close()
}

function outputLines(outputs: HTMLElement): OutputLineRect[] {
  const out: OutputLineRect[] = []
  const visit = (root: Element, dx: number, dy: number) => {
    for (const el of root.querySelectorAll<HTMLElement>('pre, iframe, img, table, .nb-md > *, math')) {
      if (el.parentElement?.closest('pre, table, .nb-md > *, math') && !el.matches('.nb-md > *')) continue
      if (el instanceof HTMLIFrameElement) {
        const d = el.contentDocument
        if (!d?.body) continue
        const f = el.getBoundingClientRect()
        // A table or <pre> inside (a DataFrame): its rows or lines; any other HTML: its blocks.
        if (d.body.querySelector('table, pre')) visit(d.body, dx + f.left, dy + f.top)
        else for (const b of d.body.children) out.push({ kind: 'block', text: (b.textContent ?? '').trim(), rect: toRect(b.getBoundingClientRect(), dx + f.left, dy + f.top) })
      } else if (el.tagName === 'PRE') preLines(el, dx, dy, out)
      else if (el.tagName === 'TABLE') {
        for (const tr of el.querySelectorAll('tr')) out.push({ kind: 'row', text: (tr.textContent ?? '').replace(/\s+/g, ' ').trim(), rect: toRect(tr.getBoundingClientRect(), dx, dy) })
      } else out.push({ kind: 'block', text: (el.textContent ?? '').trim(), rect: toRect(el.getBoundingClientRect(), dx, dy) })
    }
  }
  visit(outputs, 0, 0)
  return out
}

/** Every output frame in the cell has loaded (a DataFrame is an iframe; its height is set on load). */
const framesLoaded = (el: HTMLElement) =>
  [...el.querySelectorAll('iframe')].every((f) => f.contentDocument?.readyState === 'complete' && !!f.contentDocument.body)

async function settleScroll(el: HTMLElement) {
  let last = -1
  let still = 0
  for (let i = 0; i < 120 && still < 3; i++) {
    await frame()
    if (el.scrollTop === last) still++
    else {
      still = 0
      last = el.scrollTop
    }
  }
}

/* ------------------------------------------------------------------ the API */

async function insertCell(type: 'code' | 'markdown', source: string, after?: string): Promise<string> {
  const nb = await openNotebook()
  const cells = nb.doc.get().model?.cells ?? []
  const at = after ? cells.findIndex((c) => c.id === after) + 1 : cells.length
  if (after && at === 0) throw new Error(`warshaRecorder: no cell ${after}`)
  const id = nb.insert(at, type, source)
  await until(() => nb.scroller()?.querySelector(`[data-cell-id="${CSS.escape(id)}"]`), 5000, `cell ${id} to render`)
  await frames(2)
  return id
}

const api: WarshaRecorder = {
  get options() {
    return recording!
  },

  async load(files, opts = {}) {
    const s = await until(() => shell, 60_000, 'the app to start')
    if (!files.length) throw new Error('warshaRecorder.load: no files')
    const notebookFile = files.find((f) => /\.ipynb$/i.test(f.name))
    const picked = files.map((f) => new File([f.content as BlobPart], f.name))
    const name = opts.name ?? notebookFile?.name ?? files[0].name
    const before = notebook
    await s.importProject(name, picked)
    const nb = await until(() => notebook !== before && (!notebookFile || notebook?.path === notebookFile.name) && notebook, 60_000, 'the imported notebook to open')
    await until(() => nb.scroller()?.isConnected && nb.doc.get().model, 10_000, 'the notebook to render')
    await frames(2)
    return { notebook: nb.path }
  },

  async ready(opts = {}) {
    const timeout = opts.timeoutMs ?? 300_000
    const nb = await openNotebook()
    const kernel = kernelFor(nb.path)
    if (!kernel) throw new Error(`warshaRecorder: ${nb.path} has no kernel`)
    let timer = 0
    try {
      await Promise.race([
        kernel.load(() => {}),
        new Promise<never>((_, reject) => (timer = window.setTimeout(() => reject(new Error('warshaRecorder: Python did not boot')), timeout))),
      ])
    } finally {
      clearTimeout(timer)
    }
    if (opts.warm) {
      const key = `recorder-warm-${Date.now().toString(36)}`
      const t = transformCell(opts.warm)
      let stderr = ''
      const code = await new Promise<number | null>((resolve) => {
        void kernel
          .execute(
            nb.doc.files(),
            { notebook: key, workspace: nb.doc.owner, cellPath: `${nb.path}#cell=${key}`, source: opts.warm!, code: t.code, cellMagic: t.cellMagic, pip: t.pip },
            {
              onStdout: () => {},
              onStderr: (s) => void (stderr += s),
              onStdinRequest: () => {},
              onOutput: (kind, o) => {
                if (kind === 'error') stderr += `${String(o.ename)}: ${String(o.evalue)}`
              },
              onExit: resolve,
            },
          )
          .catch(() => resolve(1))
      })
      await kernel.restart(key)
      if (code !== 0 && stderr) throw new Error(`warshaRecorder.ready: warm-up failed: ${stderr.trim().split('\n').pop()}`)
    }
    nb.doc.session.booted()
    await frames(2)
  },

  cells() {
    return (notebook?.doc.get().model?.cells ?? []).map((c) => ({ id: c.id, type: c.type, source: c.source }))
  },

  newCodeCell: (source = '', opts = {}) => insertCell('code', source, opts.after),
  newTextCell: (source, opts = {}) => insertCell('markdown', source, opts.after),

  async type(cellId, text, opts = {}) {
    const nb = await openNotebook()
    cellModel(nb, cellId)
    const lazy = await until(() => nb.editor(cellId), 5000, `cell ${cellId}'s editor`)
    const ed = lazy.mount()
    ed.focus('end')
    const gap = 1000 / Math.max(1, Math.min(200, opts.cps ?? 14))
    const chars = [...text]
    const t0 = performance.now()
    for (let i = 0; i < chars.length; i++) {
      // Paced against the clock, not per-step sleeps, so a long cell does not drift slow.
      const due = t0 + i * gap - performance.now()
      if (due > 0) await sleep(due)
      const view = ed.view
      const at = view.state.selection.main.head
      // No userEvent: an untagged insert is what the student's code is, not "typing" —
      // so nothing auto-indents, auto-closes or pops up a completion.
      view.dispatch({ changes: { from: at, insert: chars[i] }, selection: { anchor: at + chars[i].length }, scrollIntoView: true })
    }
    await frames(2)
  },

  async run(cellId, opts = {}) {
    const nb = await openNotebook()
    const cell = cellModel(nb, cellId)
    if (cell.type !== 'code') throw new Error(`warshaRecorder.run: ${cellId} is not a code cell`)
    nb.doc.session.run([cellId])
    // As after Shift+Enter, the caret leaves: no caret or bracket match over the result.
    nb.editor(cellId)?.current?.view.contentDOM.blur()
    const el = () => nb.scroller()?.querySelector<HTMLElement>(`[data-cell-id="${CSS.escape(cellId)}"]`)
    await until(
      () => {
        const st = nb.doc.session.get().cells[cellId]?.state
        return st !== 'queued' && st !== 'running' && !nb.doc.session.busy
      },
      opts.timeoutMs ?? 300_000,
      `cell ${cellId} to finish`,
    )
    await until(() => {
      const e = el()
      return !e || framesLoaded(e)
    }, 10_000, `cell ${cellId}'s outputs to load`)
    // Frames size themselves on load and again on their ResizeObserver: let both land.
    await frames(3)
    await sleep(50)
    const done = cellModel(nb, cellId)
    return { state: nb.doc.session.get().cells[cellId]?.state ?? 'idle', executionCount: done.executionCount, outputs: done.outputs }
  },

  async scrollTo(cellId, opts = {}) {
    const nb = await openNotebook()
    const el = cellElement(nb, cellId)
    el.scrollIntoView({ block: opts.align ?? 'start', behavior: opts.smooth ? 'smooth' : 'instant' })
    const sc = nb.scroller()
    if (sc) await settleScroll(sc)
  },

  async rects(cellId) {
    const nb = await openNotebook()
    const el = cellElement(nb, cellId)
    const codeBox = el.querySelector<HTMLElement>('[data-code-box]')
    const lines: CodeLineRect[] = []
    const lazy = nb.editor(cellId)
    if (codeBox && lazy) {
      const view = lazy.mount().view
      // Rows off screen are not in the DOM until measured: ask CodeMirror to lay out first.
      await frames(1)
      const content = view.contentDOM.getBoundingClientRect()
      const scroller = view.scrollDOM.getBoundingClientRect()
      for (let n = 1; n <= view.state.doc.lines; n++) {
        const line = view.state.doc.line(n)
        const block = view.lineBlockAt(line.from)
        const top = view.documentTop + block.top
        const row = toRect({ left: scroller.left, top, width: scroller.width, height: block.height })
        let rect: Rect = toRect({ left: content.left, top, width: 0, height: block.height })
        try {
          const { node } = view.domAtPos(line.from)
          const lineEl = (node.nodeType === 1 ? (node as Element) : node.parentElement)?.closest('.cm-line')
          if (lineEl && line.length) {
            const range = document.createRange()
            range.selectNodeContents(lineEl)
            const r = range.getBoundingClientRect()
            if (r.width) rect = toRect(r)
          } else if (lineEl) {
            const r = lineEl.getBoundingClientRect()
            rect = toRect({ left: r.left + parseFloat(getComputedStyle(lineEl).paddingLeft || '0'), top: r.top, width: 0, height: r.height })
          }
        } catch {
          /* a line outside the rendered viewport keeps the computed box */
        }
        lines.push({ n, text: line.text, rect, row })
      }
    }
    const outputs = el.querySelector<HTMLElement>('.nb-outputs')
    return {
      cell: toRect(el.getBoundingClientRect()),
      code: codeBox ? toRect(codeBox.getBoundingClientRect()) : null,
      lines,
      output: outputs ? toRect(outputs.getBoundingClientRect()) : null,
      outputLines: outputs ? outputLines(outputs) : [],
    }
  },

  async select(cellId) {
    const nb = await openNotebook()
    if (cellId) cellModel(nb, cellId)
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    nb.select(cellId)
    await frames(2)
  },
}

declare global {
  interface Window {
    /** Present only in recording mode (`?record=1`) — see src/recording.ts. */
    __warshaRecorder?: WarshaRecorder
  }
}

/** Called once from main.tsx, before the first render. */
export function installRecording() {
  if (!recording) return
  const root = document.documentElement
  root.dataset.recording = ''
  root.style.setProperty('--rec-font', `${recording.fontSize}px`)
  root.style.setProperty('--rec-out-font', `${recording.outputFontSize}px`)
  root.style.setProperty('--rec-md-zoom', String(Math.round((recording.fontSize / 16) * 100) / 100))
  window.__warshaRecorder = api
}
