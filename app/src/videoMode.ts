/**
 * Video mode — `?video=1`: a deterministic driver for teaching videos made by catodemy-videos.
 *
 * Off by default and inert otherwise: nothing here runs, and `window.__warshaVideo` does not
 * exist, unless the URL asks for it. Unlike `?record=1` (recording.ts), it changes NOTHING about
 * how Warsha looks: the activity bar, explorer, tabs, run bar, console and status bar are exactly
 * what a student sees. What it adds is a way to put the IDE into a given state instantly, so a
 * video frame is a pure function of time and any frame can be captured alone, in any order, by
 * any number of browsers in parallel:
 *
 *   load(files, {entry})   a new project from these files, the entry file open in the editor
 *   run({stdin})           a REAL run through the student's own Run path (CheerpJ / Pyodide …);
 *                          resolves with the console transcript, exit code and duration
 *   show(state)            the editor holds this text, caret here, scrolled to this line; the
 *                          console holds this transcript with this run status — no typing in
 *                          real time, no run in real time, no history: the same state always
 *                          paints the same pixels
 *
 * The only visual difference is that the caret does not blink on its own (the caller decides,
 * per frame, whether it is on), because a CSS blink driven by the wall clock is not a function
 * of the video's time.
 */
import { EditorView } from '@codemirror/view'
import type { ConsoleBuffer } from './console/buffer'
import type { RunnerState, RunStatus } from './hooks/useRunner'
import { runtimeFor } from './runtime'
import { JavaRuntime, type JavaTestReport } from '../../runtimes/java/src'
import {
  consoleScrollDelta,
  isCutTop,
  lineScrollY,
  replayConsole,
  transcriptLines,
  videoFlags,
  wholeRowScrollTop,
  type VideoSegment,
} from './videoModeCore'

const flags = (() => {
  try {
    return typeof window !== 'undefined' ? videoFlags(location.search) : { video: false, nowarm: false }
  } catch {
    return { video: false, nowarm: false }
  }
})()
/** `?video=1`: video mode is on in this tab. False for every student. */
export const video: boolean = flags.video
/** `?video=1&nowarm=1`: a picture-taking tab — it never runs anything, so nothing is pre-warmed. */
export const videoNoWarm: boolean = flags.nowarm

export interface VideoRect {
  x: number
  y: number
  width: number
  height: number
}

/** What the shell (App.tsx) hands the video driver. */
export interface VideoShell {
  importProject(name: string, files: File[], entry: string): Promise<void>
  /** The file Run starts (the project's entry). */
  entry(): string | null
  /** The live runner (not the overridden view): run, submitStdin, status. */
  runner(): {
    status: RunStatus
    exitCode: number | null
    durationMs: number | null
    busy: boolean
    run: () => Promise<void>
    submitStdin: (line: string) => 'sent' | 'queued' | 'ignored'
  }
  buffer: ConsoleBuffer
  /** Shows this run state in the run bar, console and status bar instead of the live one (null: live). */
  setView(v: Partial<RunnerState> | null): void
  setConsoleOpen(open: boolean): void
  /** Save every open file, as Ctrl+S (and Run) do. */
  saveAll(): Promise<boolean>
}

export interface VideoState {
  /** The whole text of the open file. */
  doc: string
  /** What is saved on disk for it (the last Run saved it): the tab shows the unsaved dot exactly when doc differs. */
  savedDoc?: string
  /** Caret offset in `doc`; null = no caret (editor not focused). */
  caret: number | null
  /** The caret is drawn in this frame (its blink, decided by the caller); default true. */
  caretOn?: boolean
  /** A range [from, to) that must be on screen: scrolled into view (minimally, from `top`) if it is not. */
  focus?: [number, number] | null
  /** Lines kept visible beyond the focus range (default 0.5; 1.5 when a new line is about to be typed below it). */
  focusPad?: number
  /** Output text the console is scrolled to (the newest highlighted output), as a student scrolls to what is talked about. */
  consoleFocus?: string | null
  /** The editor scrolled so this (0-based, fractional) logical line is at the top. */
  top: number
  /** null = no run yet: the run bar only, as a fresh project shows it. */
  console: null | {
    /** In order; a figure the program drew (plt.show()) is a segment of kind 'image' carrying it, on its own row. */
    segments: VideoSegment[]
    status: RunStatus
    exitCode: number | null
    durationMs: number | null
    /** The program is waiting for a line (the console's input row is shown). */
    stdinTyped?: string
  }
  /** Code ranges whose boxes the caller wants back (marks, selections, badges drawn over the picture). */
  ranges?: { id: string; from: number; to: number }[]
  /** Console texts whose boxes the caller wants back (the last occurrence). */
  outTexts?: { id: string; text: string }[]
}

export interface VideoShown {
  editor: VideoRect
  console: VideoRect | null
  ranges: Record<string, VideoRect[]>
  outTexts: Record<string, VideoRect[]>
  /** Code font size in CSS px, line height of the editor, first/last visible logical line (1-based). */
  font: number
  /** Console text size in CSS px (null without a console transcript on screen). */
  consoleFont: number | null
  lineHeight: number
  /** The top row of the editor is cut (scrolled to part of a row). */
  cutTop: boolean
  visible: [number, number]
  /** Figures the program drew (a plot in the console), the part of each inside the console: their colours are the program's. */
  figures: VideoRect[]
}

let shell: VideoShell | null = null
const waiters = new Set<() => void>()
export function registerVideoShell(s: VideoShell | null) {
  if (!video) return
  shell = s
  for (const w of [...waiters]) w()
}

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()))
const frames = async (n: number) => {
  for (let i = 0; i < n; i++) await frame()
}
function until<T>(test: () => T | null | undefined | false, timeoutMs: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t0 = performance.now()
    const tick = () => {
      let v: T | null | undefined | false
      try {
        v = test()
      } catch (e) {
        return reject(e)
      }
      if (v) return resolve(v as T)
      if (performance.now() - t0 > timeoutMs) return reject(new Error(`warshaVideo: timed out waiting for ${what}`))
      setTimeout(tick, 16)
    }
    tick()
  })
}
const rect = (r: DOMRect | { left: number; top: number; width: number; height: number }): VideoRect => ({
  x: Math.round(r.left * 100) / 100,
  y: Math.round(r.top * 100) / 100,
  width: Math.round(r.width * 100) / 100,
  height: Math.round(r.height * 100) / 100,
})

/** The open file's editor (not a notebook cell's). */
function fileEditor(): EditorView | null {
  const dom = [...document.querySelectorAll<HTMLElement>('.cm-editor')].find((e) => !e.closest('[data-cell-id]') && e.offsetParent)
  return dom ? EditorView.findFromDOM(dom) : null
}

function rangeRects(view: EditorView, from: number, to: number): VideoRect[] {
  const out: VideoRect[] = []
  const box = view.scrollDOM.getBoundingClientRect()
  for (let pos = from; pos <= to; ) {
    const line = view.state.doc.lineAt(pos)
    const a = Math.max(from, line.from)
    const b = Math.min(to, line.to)
    // Per visual row: a wrapped line gives one box per row.
    let s = a
    while (s <= b) {
      const ca = view.coordsAtPos(s, 1)
      if (!ca) break
      let e = s
      while (e < b) {
        const c = view.coordsAtPos(e + 1, -1)
        if (!c || Math.abs(c.top - ca.top) > 2) break
        e++
      }
      const cb = view.coordsAtPos(e, -1)
      if (cb && cb.right > ca.left && ca.top >= box.top - 1 && ca.bottom <= box.bottom + 1)
        out.push(rect({ left: ca.left, top: Math.min(ca.top, cb.top), width: cb.right - ca.left, height: Math.max(ca.bottom, cb.bottom) - Math.min(ca.top, cb.top) }))
      // the next row starts AT the wrap position (its first character is drawn there, side 1), never one past it
      if (e >= b) break
      s = e > s ? e : e + 1
    }
    if (line.to >= to) break
    pos = line.to + 1
  }
  return out
}

/** The console's transcript (by class, not by its translated aria-label). */
function consoleOutput(): HTMLElement | null {
  return document.querySelector<HTMLElement>('section.console-panel .console-transcript')
}

/** Boxes of the last occurrence of `text` in the console transcript. */
function outRects(text: string, scroll = false): VideoRect[] {
  const root = consoleOutput()
  if (!root || !text) return []
  const nodes: Text[] = []
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null) nodes.push(n)
  const full = nodes.map((n) => n.data).join('')
  const at = full.lastIndexOf(text)
  if (at < 0) return []
  const locate = (offset: number): [Text, number] => {
    let acc = 0
    for (const n of nodes) {
      if (offset <= acc + n.data.length) return [n, offset - acc]
      acc += n.data.length
    }
    const last = nodes[nodes.length - 1]
    return [last, last.data.length]
  }
  const r = document.createRange()
  const [sn, so] = locate(at)
  const [en, eo] = locate(at + text.length)
  r.setStart(sn, so)
  r.setEnd(en, eo)
  // The console is scrolled (least movement) so the marked output is inside it, as a student would scroll to it; only the
  // boxes inside the console's window count (a box over the console's header would highlight nothing).
  let sc: HTMLElement | null = sn.parentElement
  while (sc && !(sc.scrollHeight > sc.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement
  const rs = () => [...r.getClientRects()].filter((x) => x.width > 0)
  if (sc) {
    const box = sc.getBoundingClientRect(), got = rs()
    if (scroll && got.length)
      sc.scrollTop += consoleScrollDelta(Math.min(...got.map((x) => x.top)), Math.max(...got.map((x) => x.bottom)), box.top, box.bottom)
    const b2 = sc.getBoundingClientRect()
    return rs().filter((x) => x.top >= b2.top - 1 && x.bottom <= b2.bottom + 1).map(rect)
  }
  return rs().map(rect)
}

let lastConsoleKey = ''
/** A notice (the import's "Imported … — 1 file", a save) is closed, as a student would, so it never sits over a frame. */
// The notice stack (components/ui/Toast.tsx): its state contract is `role="status"` on the stack and `data-kind` on each row.
const TOASTS = '[role="status"] > [data-kind]'
async function closeToasts() {
  if (!document.querySelector(TOASTS)) return
  for (const b of document.querySelectorAll<HTMLButtonElement>(TOASTS + ' button')) b.click()
  await until(() => !document.querySelector(TOASTS), 10_000, 'the notice to close').catch(() => {})
}
let lastSaved: string | null = null

const api = {
  async load(files: { name: string; content: string }[], opts: { name?: string; entry: string }) {
    const s = await until(() => shell, 60_000, 'the app to start')
    // A project switch clears the console (App.tsx adoptProject/replaceProject): the next show() must set it again,
    // even when its transcript equals the last one shown.
    lastConsoleKey = ''
    await s.importProject(opts.name ?? opts.entry, files.map((f) => new File([f.content], f.name)), opts.entry)
    const want = files.find((f) => f.name === opts.entry)?.content
    await until(() => {
      const v = fileEditor()
      return v && (want === undefined || v.state.doc.toString() === want)
    }, 30_000, `${opts.entry} to open in the editor`)
    lastSaved = want ?? null
    // The import's notice ("Imported … — 1 file") can arrive a moment after the file opens: wait for it, then close it.
    await until(() => document.querySelector(TOASTS), 3_000, 'the import notice').catch(() => {})
    await closeToasts()
    await frames(2)
  },

  /** A real run of the project as it is in the editor now, through the Run button's own path. */
  async run(opts: { stdin?: string[]; timeoutMs?: number } = {}) {
    const s = await until(() => shell, 60_000, 'the app to start')
    s.setView(null)
    lastConsoleKey = ''
    s.setConsoleOpen(true)
    const stdin = [...(opts.stdin ?? [])]
    const t0 = performance.now()
    let r = s.runner()
    await until(() => !(r = s.runner()).busy, 30_000, 'the runner to be free')
    // Run/Stop ignores a press within 250 ms of its last swap (a thumb's double tap): wait it out.
    await new Promise((res) => setTimeout(res, 300))
    // The file is saved first, and again until it lands: under load a save can fail once, and Run would then print
    // "Warsha could not save to this device…" into the transcript, which a video must never show.
    for (let i = 0; !(await s.saveAll()); i++) {
      if (i >= 5) throw new Error('Warsha could not save the project before the run')
      await new Promise((res) => setTimeout(res, 500))
    }
    // Java: the JVM boots and compiles the project ahead (JavaRuntime.prepare, started by the pre-warm effect);
    // waiting for it makes the first run a launch, as a student's is. Other runtimes are run as they are.
    const entry = s.entry()
    const rt = entry ? runtimeFor(entry) : null
    if (rt instanceof JavaRuntime) await rt.whenWarm()
    const before = s.buffer.getSnapshot()
    void r.run()
    // Started = busy, or (a run so fast it already ended) a fresh transcript.
    await until(() => (r = s.runner()).busy || s.buffer.getSnapshot() !== before, 10_000, 'the run to start')
    await until(
      () => {
        r = s.runner()
        if (r.status === 'waiting' && stdin.length) {
          // A line is handed over only once the program asks for it, as a student would type it.
          r.submitStdin(stdin.shift()!)
          return false
        }
        return !r.busy
      },
      opts.timeoutMs ?? 300_000,
      'the run to finish',
    )
    s.buffer.catchUp()
    await frames(2)
    r = s.runner()
    const snap = s.buffer.getSnapshot()
    return {
      status: r.status,
      exitCode: r.exitCode,
      durationMs: r.durationMs,
      wallMs: Math.round(performance.now() - t0),
      text: s.buffer.toText(),
      lines: transcriptLines(snap.lines),
      /** A JUnit test class's results (JavaRuntime.lastTests), else null. */
      tests: (rt instanceof JavaRuntime ? rt.lastTests : null) as JavaTestReport | null,
    }
  },

  /** Puts the IDE in this state. Same state in, same pixels out. */
  async show(st: VideoState): Promise<VideoShown> {
    const s = await until(() => shell, 60_000, 'the app to start')
    const view = await until(() => fileEditor(), 10_000, 'an open file editor')
    // The saved file first (history-free: what is on disk is set, not inherited from earlier states), then the editor's text.
    if (st.savedDoc !== undefined && st.savedDoc !== lastSaved) {
      const cur = view.state.doc.toString()
      if (cur !== st.savedDoc) view.dispatch({ changes: { from: 0, to: cur.length, insert: st.savedDoc } })
      await s.saveAll()
      lastSaved = st.savedDoc
    }
    await closeToasts()
    const doc = view.state.doc.toString()
    const caret = st.caret == null ? null : Math.max(0, Math.min(st.doc.length, st.caret))
    view.dispatch({
      changes: doc === st.doc ? undefined : { from: 0, to: doc.length, insert: st.doc },
      selection: { anchor: caret ?? 0 },
    })
    if (caret == null) view.contentDOM.blur()
    else view.focus()
    document.documentElement.dataset.videoCaret = st.caretOn === false ? '0' : '1'
    // Console: the transcript and the run state, set — not replayed.
    const key = JSON.stringify(st.console)
    if (key !== lastConsoleKey) {
      lastConsoleKey = key
      if (!st.console) {
        s.buffer.clear()
        s.setView({ status: 'idle', exitCode: null, durationMs: null, progress: null, busy: false, failure: null })
        s.setConsoleOpen(false)
      } else {
        const c = st.console
        replayConsole(s.buffer, c.segments)
        s.setView({ status: c.status, exitCode: c.exitCode, durationMs: c.durationMs, progress: null, busy: c.status === 'running' || c.status === 'waiting', failure: null })
        s.setConsoleOpen(true)
      }
    }
    // React commits, then the editor measures; scroll after both, then measure again.
    await frames(2)
    const lines = view.state.doc.lines
    const at = (n: number) => view.lineBlockAt(view.state.doc.line(Math.max(1, Math.min(lines, n))).from).top
    view.scrollDOM.scrollTop = Math.round(lineScrollY(st.top, lines, at))
    view.scrollDOM.scrollLeft = 0
    view.requestMeasure()
    await frames(2)
    // The line being worked on is never hidden: if the planned line leaves it below (or above) the editor's
    // window, scroll the least that shows it — the same rule as a real editor following its caret, but from a
    // fixed starting point, so the result depends only on this state.
    if (st.focus) {
      const [fa, fb] = st.focus.map((x) => Math.max(0, Math.min(view.state.doc.length, x)))
      const a = view.lineBlockAt(fa), b = view.lineBlockAt(fb)
      // On whole rows: a row half under the tab strip is never left at the top.
      const sTop = wholeRowScrollTop({
        scrollTop: view.scrollDOM.scrollTop,
        viewHeight: view.scrollDOM.clientHeight,
        lineHeight: view.defaultLineHeight,
        base: view.lineBlockAt(0).top,
        aTop: a.top,
        bBottom: b.bottom,
        pad: view.defaultLineHeight * (st.focusPad ?? 0.5),
      })
      if (sTop !== view.scrollDOM.scrollTop) {
        view.scrollDOM.scrollTop = Math.round(sTop)
        view.requestMeasure()
        await frames(2)
      }
    }
    // The console's input row (a program waiting for a line) shows what the "student" has typed so far.
    const input = document.querySelector<HTMLInputElement>('section.console-panel .stdin-input')
    if (input && st.console?.stdinTyped !== undefined) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(input, st.console.stdinTyped)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await frames(1)
    }
    await closeToasts()
    const ranges: Record<string, VideoRect[]> = {}
    for (const r of st.ranges ?? []) ranges[r.id] = rangeRects(view, Math.min(r.from, view.state.doc.length), Math.min(r.to, view.state.doc.length))
    const outTexts: Record<string, VideoRect[]> = {}
    // scroll first (the console re-renders after a scroll), then measure on the settled picture
    if (st.consoleFocus) { outRects(st.consoleFocus, true); await frames(3) }
    for (const o of st.outTexts ?? []) outTexts[o.id] = outRects(o.text)
    const sc = view.scrollDOM.getBoundingClientRect()
    const top = view.lineBlockAtHeight(view.scrollDOM.scrollTop)
    const bottom = view.lineBlockAtHeight(view.scrollDOM.scrollTop + view.scrollDOM.clientHeight - 1)
    const panel = document.querySelector<HTMLElement>('section.console-panel')
    return {
      editor: rect(sc),
      console: panel ? rect(panel.getBoundingClientRect()) : null,
      ranges,
      outTexts,
      font: parseFloat(getComputedStyle(view.contentDOM).fontSize),
      consoleFont: (() => {
        const o = consoleOutput()
        const t = o && [...o.querySelectorAll('*')].find((e) => e.childNodes.length && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()))
        return t ? parseFloat(getComputedStyle(t).fontSize) : null
      })(),
      lineHeight: view.defaultLineHeight,
      cutTop: isCutTop(view.scrollDOM.scrollTop, view.lineBlockAt(0).top, view.defaultLineHeight),
      visible: [view.state.doc.lineAt(top.from).number, view.state.doc.lineAt(bottom.from).number],
      figures: (() => {
        const o = consoleOutput(); if (!o) return []
        const box = o.getBoundingClientRect()
        return [...o.querySelectorAll('img')].map((im) => {
          const r = im.getBoundingClientRect()
          const x0 = Math.max(r.left, box.left), y0 = Math.max(r.top, box.top), x1 = Math.min(r.right, box.right), y1 = Math.min(r.bottom, box.bottom)
          return x1 > x0 && y1 > y0 ? rect(new DOMRect(x0, y0, x1 - x0, y1 - y0)) : null
        }).filter((r): r is VideoRect => r !== null)
      })(),
    }
  },
}

export type WarshaVideo = typeof api

declare global {
  interface Window {
    /** Present only in video mode (`?video=1`) — see src/videoMode.ts. */
    __warshaVideo?: WarshaVideo
  }
}

/** Called once from main.tsx, before the first render. */
export function installVideo() {
  if (!video) return
  document.documentElement.dataset.video = ''
  // The caret's blink is wall-clock CSS; in a video the caller decides per frame whether it is on.
  const st = document.createElement('style')
  // The console's text follows the editor's size (0.9×) so output is as readable in a video as the code above it;
  // a desktop console is set much smaller than code, which a phone screen cannot read.
  st.textContent =
    'html[data-video] .cm-cursorLayer{animation:none!important}' +
    'html[data-video][data-video-caret="0"] .cm-cursorLayer{visibility:hidden}' +
    'html[data-video] section.console-panel .console-transcript,html[data-video] section.console-panel .stdin-input{font-size:var(--video-console-font,23px)!important;line-height:1.4!important}'
  document.head.append(st)
  window.__warshaVideo = api
}
