// @ts-check
/**
 * What the daemon does in one Warsha tab, through video mode's API (`?video=1`, app/src/videoMode.ts):
 * load a project, run it for real, put the IDE in a state, take a picture. Nothing here reaches into the
 * app beyond that API, except two things a student can see and do: read the run state in the status bar,
 * and press Stop.
 */

/** @typedef {import('playwright-core').Page} Page */
/** @typedef {{ name: string, content: string }} ProjectFile */
/**
 * @typedef {object} RunResult
 * @property {string} entry
 * @property {string} lang
 * @property {string} status       ok | failed | stopped (Warsha's run status)
 * @property {number | null} exitCode
 * @property {number | null} durationMs   the run as Warsha's console reports it
 * @property {number} loadMs        importing the project into Warsha (part of wallMs)
 * @property {number} wallMs        load + save + (warm-up wait) + run, as the caller waited
 * @property {string} text          the console transcript
 * @property {unknown} tests        the JUnit report (JavaRuntime.lastTests), else null
 * @property {null | 'timeout' | 'stdin'} stopped  Stop was pressed: the time ran out, or the program waited for input it was not given
 * @property {boolean} warm         this tab had already run this language (its engine was up)
 * @property {number} tab
 */

const STATE = 'footer[aria-label="Status bar"] .status-remote'
/** A program that has waited this long for a line was given all of its stdin (video mode hands a line within a frame). */
export const STDIN_WAIT_MS = 1500
/** Past the caller's timeout: how long a run may spend getting ready (engine boot, compile) before it is stopped anyway. */
export const PREPARE_GRACE_MS = 300_000

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms))

/**
 * Polls `test` in the page until it is true; survives the page navigating meanwhile (a first visit's reload).
 * @param {Page} page @param {() => unknown} test @param {number} timeoutMs @param {string} what
 */
export async function waitInPage(page, test, timeoutMs, what) {
  const t0 = Date.now()
  for (;;) {
    const ok = await page.evaluate(test).catch(() => false)
    if (ok) return
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out after ${Math.round(timeoutMs / 1000)} s waiting for ${what}`)
    await sleep(250)
  }
}

/** @param {Page} page @param {ProjectFile[]} files @param {{ name: string, entry: string }} opts */
export async function load(page, files, opts) {
  await page.evaluate(([f, o]) => /** @type {any} */ (window).__warshaVideo.load(f, o), /** @type {const} */ ([files, opts]))
}

/**
 * The run state the status bar shows, and whether the console shows a progress block (an engine booting,
 * Java compiling inside the run): that time is Warsha getting ready, not the program running.
 * @param {Page} page
 */
const runState = (page) =>
  page
    .evaluate((sel) => ({ state: document.querySelector(sel)?.getAttribute('data-state') ?? null, preparing: !!document.querySelector('section.console-panel [data-phase]') }), STATE)
    .catch(() => ({ state: null, preparing: false }))

/** Presses Stop, as a student would (the Run button turns into Stop while a program runs). @param {Page} page */
export async function pressStop(page) {
  await page.locator('button[aria-pressed="true"]').first().click({ timeout: 5000 }).catch(() => {})
}

/**
 * Runs the loaded project through video mode's run() (the Run button's own path), watching it from
 * outside: a program still running after `timeoutMs`, or waiting for a line nobody will type, is stopped
 * with Stop — so a caller gets the transcript so far instead of a hang.
 * @param {Page} page
 * @param {{ stdin: string[], timeoutMs: number }} o
 */
export async function runLoaded(page, o) {
  let done = false
  // The watcher's nap ends the moment the run does, so a finished run is not held up to a whole poll interval.
  let wake = /** @type {(v?: unknown) => void} */ (() => {})
  const nap = (/** @type {number} */ ms) => new Promise((r) => { wake = r; setTimeout(r, ms) })
  /** @type {null | 'timeout' | 'stdin'} */
  let stopped = null
  const t0 = Date.now()
  const run = page.evaluate(
    ([stdin, t]) => /** @type {any} */ (window).__warshaVideo.run({ stdin, timeoutMs: t }),
    /** @type {const} */ ([o.stdin, o.timeoutMs + PREPARE_GRACE_MS + 60_000]),
  )
  const watch = (async () => {
    // The timeout counts the program's own time: running or waiting, with no progress block up.
    let programMs = 0
    let last = Date.now()
    /** @type {number | null} */
    let waitingSince = null
    while (!done) {
      await nap(200)
      if (done) return
      const { state, preparing } = await runState(page)
      const now = Date.now()
      if ((state === 'running' || state === 'waiting') && !preparing) programMs += now - last
      last = now
      waitingSince = state === 'waiting' ? (waitingSince ?? now) : null
      if (waitingSince && now - waitingSince > STDIN_WAIT_MS) stopped = 'stdin'
      else if (programMs > o.timeoutMs || now - t0 > o.timeoutMs + PREPARE_GRACE_MS) stopped = 'timeout'
      if (stopped) {
        await pressStop(page)
        return
      }
    }
  })()
  try {
    const r = await run
    return { status: String(r.status), exitCode: r.exitCode ?? null, durationMs: r.durationMs ?? null, text: String(r.text ?? ''), tests: r.tests ?? null, stopped }
  } finally {
    done = true
    wake()
    await watch
  }
}

/**
 * Puts the IDE in a video state (show()) and returns the boxes it measured. Fields a caller leaves out
 * get a still picture of the open file: its text, scrolled to the top, no caret, no console.
 * @param {Page} page @param {Record<string, unknown>} state @param {string} doc
 */
export async function show(page, state, doc) {
  const st = { doc, top: 0, caret: null, console: null, ...state }
  return page.evaluate((s) => /** @type {any} */ (window).__warshaVideo.show(s), st)
}
