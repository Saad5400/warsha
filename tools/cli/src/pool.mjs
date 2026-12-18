// @ts-check
/**
 * One headless Chromium with a persistent profile, and a small pool of Warsha tabs kept warm in it.
 *
 * Each tab is its own origin (127.0.0.1:<port>, one port per slot), so the tabs never share storage and
 * none of them shows "Warsha is open in another tab". The second tab opens only when a request has to
 * wait and the box has memory to spare; extra tabs close again when idle or when memory runs low. A tab
 * that crashes is replaced; one that has imported many projects is wiped and reloaded.
 */
import { chromium } from 'playwright-core'
import { browserMemory, systemMemory } from './mem.mjs'
import { load, pressStop, runLoaded, show, waitInPage } from './tab.mjs'
import { langOf } from './project.mjs'

/** @typedef {import('./tab.mjs').RunResult} RunResult */
/** @typedef {import('./tab.mjs').ProjectFile} ProjectFile */
/**
 * @typedef {object} Tab
 * @property {number} id
 * @property {number} slot
 * @property {string} origin
 * @property {import('playwright-core').Page | null} page
 * @property {'starting' | 'ready' | 'busy' | 'warming' | 'dead'} state
 * @property {Set<string>} warm      languages whose engine is up in this tab
 * @property {Set<string>} cold      languages to warm while the tab is idle (not yet warmed, or engine replaced by a Stop)
 * @property {number} runs
 * @property {number} loads
 * @property {number} startedAt
 * @property {number | null} bootMs
 * @property {number} lastUsed
 * @property {string | null} error
 */
/**
 * @typedef {object} PoolOptions
 * @property {string} chrome
 * @property {string} profile
 * @property {string[]} origins       one per slot; the pool never has more tabs than origins
 * @property {string[]} warm          languages warmed in every new tab, in order (java, junit, python, …); the tab takes calls after the first
 * @property {boolean} junit          the build runs JUnit (main since #51); without it a JUnit warm-up is skipped
 * @property {number} minFreeMb       a second tab opens only with this much memory available
 * @property {number} criticalMb      below this, idle extra tabs are closed
 * @property {number} shrinkMs        an extra tab idle this long is closed
 * @property {number} recycleLoads    a tab that imported this many projects is wiped and reloaded
 * @property {{ width: number, height: number, scale: number, font: number, consoleFont: number }} geometry
 * @property {(line: string) => void} log
 */

const WARMUPS = /** @type {Record<string, { entry: string, content: string }>} */ ({
  java: { entry: 'Main.java', content: 'public class Main {\n    public static void main(String[] args) {\n        System.out.println("warm");\n    }\n}\n' },
  junit: {
    entry: 'WarmTest.java',
    content: 'import org.junit.jupiter.api.Test;\nimport static org.junit.jupiter.api.Assertions.*;\n\npublic class WarmTest {\n    @Test\n    void warm() { assertTrue(true); }\n}\n',
  },
  python: { entry: 'main.py', content: 'print("warm")\n' },
  csharp: { entry: 'Program.cs', content: 'System.Console.WriteLine("warm");\n' },
  c: { entry: 'main.c', content: '#include <stdio.h>\nint main(void) { puts("warm"); return 0; }\n' },
})
const isCrash = (/** @type {unknown} */ e) => /crash|Target (page, context or browser )?(has been )?closed|browser has been closed/i.test(String(/** @type {Error} */ (e)?.message ?? e))

export class Pool {
  /** @param {PoolOptions} o */
  constructor(o) {
    this.o = o
    /** @type {Tab[]} */
    this.tabs = []
    /** @type {{ lang: string, resolve: (t: Tab) => void, reject: (e: Error) => void }[]} */
    this.waiters = []
    /** @type {import('playwright-core').BrowserContext | null} */
    this.context = null
    /** @type {Promise<import('playwright-core').BrowserContext> | null} */
    this.launching = null
    this.nextId = 1
    this.closed = false
    this.failures = 0
    /** @type {string | null} */
    this.fatal = null
    this.lowMemNote = 0
    this.watchdog = setInterval(() => this.guard(), 10_000)
    this.watchdog.unref()
  }

  /** Launches the browser and starts the first tab (its warm-up runs in the background). */
  start() {
    this.spawn(0)
  }

  /** @returns {Promise<import('playwright-core').BrowserContext>} */
  browser() {
    if (this.context) return Promise.resolve(this.context)
    this.launching ??= (async () => {
      const g = this.o.geometry
      const ctx = await chromium.launchPersistentContext(this.o.profile, {
        executablePath: this.o.chrome,
        headless: true,
        viewport: { width: g.width, height: g.height },
        deviceScaleFactor: g.scale,
        // The capture's rendering flags (catodemy-videos capture/warsha_capture.mjs), so a picture here looks like a frame there.
        args: ['--font-render-hinting=none', '--disable-lcd-text', '--force-color-profile=srgb', '--disable-dev-shm-usage'],
      })
      // Never count a robot as a student, and never reach the accounts API.
      await ctx.route(/^https:\/\/(analytics|warsha-api)\.sb\.sa\//, (r) => r.abort())
      // A student's own settings, as the capture sets them: English UI, the editor font of the video.
      await ctx.addInitScript(
        ([font, consoleFont]) => {
          try {
            const k = 'warsha.prefs.v1'
            const p = JSON.parse(localStorage.getItem(k) || '{}')
            if (p.fontSize !== font || p.locale !== 'en') localStorage.setItem(k, JSON.stringify({ ...p, fontSize: font, locale: 'en' }))
          } catch {
            // a sandboxed preview frame has no storage
          }
          document.addEventListener('DOMContentLoaded', () => document.documentElement.style.setProperty('--video-console-font', `${consoleFont}px`))
        },
        [g.font, g.consoleFont],
      )
      ctx.on('close', () => {
        if (this.closed) return
        this.o.log('the browser went away; it is started again on the next call')
        this.context = null
        for (const t of this.tabs) t.state = 'dead'
        this.tabs = this.tabs.filter((t) => t.state !== 'dead')
        this.dispatch()
      })
      for (const p of ctx.pages()) await p.close().catch(() => {})
      this.context = ctx
      return ctx
    })().finally(() => {
      this.launching = null
    })
    return this.launching
  }

  /** Opens a tab in `slot`: a fresh origin storage, Warsha in video mode, the configured languages warmed. @param {number} slot */
  spawn(slot) {
    /** @type {Tab} */
    const tab = { id: this.nextId++, slot, origin: this.o.origins[slot], page: null, state: 'starting', warm: new Set(), cold: new Set(), runs: 0, loads: 0, startedAt: Date.now(), bootMs: null, lastUsed: Date.now(), error: null }
    this.tabs.push(tab)
    this.o.log(`tab ${tab.id}: starting on ${tab.origin}`)
    this.boot(tab).then(
      () => {
        this.failures = 0
        this.fatal = null
        tab.bootMs = Date.now() - tab.startedAt
        tab.state = 'ready'
        this.o.log(`tab ${tab.id}: ready in ${(tab.bootMs / 1000).toFixed(1)} s (warm: ${[...tab.warm].join(', ') || 'nothing'})`)
        this.dispatch()
      },
      (e) => {
        tab.error = String(e?.message ?? e)
        this.o.log(`tab ${tab.id}: failed to start: ${tab.error}`)
        void this.drop(tab)
        if (++this.failures >= 3) {
          this.fatal = `Warsha did not start in the browser (3 tries): ${tab.error}`
          for (const w of this.waiters.splice(0)) w.reject(new Error(this.fatal))
          this.failures = 0
        } else if (!this.closed) setTimeout(() => this.dispatch(), 2000)
      },
    )
    return tab
  }

  /** @param {Tab} tab */
  async boot(tab) {
    const ctx = await this.browser()
    tab.page ??= await ctx.newPage()
    const page = tab.page
    page.on('crash', () => {
      this.o.log(`tab ${tab.id}: the page crashed`)
      const was = tab.state
      tab.state = 'dead'
      if (was !== 'busy') void this.drop(tab).then(() => this.dispatch())
    })
    page.on('pageerror', (e) => this.o.log(`tab ${tab.id}: page error: ${String(e.message).slice(0, 300)}`))
    // Projects imported by an earlier tab here are gone: every tab starts with an empty Warsha.
    if (page.url() !== 'about:blank') await page.goto('about:blank')
    const cdp = await ctx.newCDPSession(page)
    await cdp.send('Storage.clearDataForOrigin', { origin: tab.origin, storageTypes: 'file_systems,indexeddb,local_storage,websql' }).catch(() => {})
    await cdp.detach().catch(() => {})
    await page.goto(`${tab.origin}/?video=1`, { waitUntil: 'load', timeout: 120_000 })
    await waitInPage(page, () => !!(/** @type {any} */ (window).__warshaVideo) && self.crossOriginIsolated, 120_000, 'Warsha video mode in the tab')
    // The first language now (a call is usually waiting for it); the others later, while the tab is idle.
    const [first, ...rest] = this.o.warm.filter((l) => WARMUPS[l] && (l !== 'junit' || this.o.junit))
    if (first) await this.warmUp(tab, first)
    for (const l of rest) if (!tab.warm.has(l)) tab.cold.add(l)
  }

  /** Runs a tiny program so the language's engine is up (Java: the JVM booted and its compiler warm). @param {Tab} tab @param {string} lang */
  async warmUp(tab, lang) {
    const w = WARMUPS[lang]
    if (!w || (lang === 'junit' && !this.o.junit) || !tab.page) return
    const t0 = Date.now()
    try {
      await load(tab.page, [{ name: w.entry, content: w.content }], { name: `warm-${lang}`, entry: w.entry })
      tab.loads++
      const r = await runLoaded(tab.page, { stdin: [], timeoutMs: 60_000 })
      if (r.status === 'ok') tab.warm.add(lang)
      if (lang === 'junit' && r.tests) tab.warm.add('java')
      this.o.log(`tab ${tab.id}: ${lang} warm-up ${r.status} in ${((Date.now() - t0) / 1000).toFixed(1)} s`)
    } catch (e) {
      if (isCrash(e)) throw e
      this.o.log(`tab ${tab.id}: ${lang} warm-up failed: ${String(/** @type {Error} */ (e).message).slice(0, 300)}`)
    }
  }

  /** @param {Tab} tab */
  async drop(tab) {
    this.tabs = this.tabs.filter((t) => t !== tab)
    tab.state = 'dead'
    await tab.page?.close().catch(() => {})
  }

  /**
   * Runs `fn` on a free tab — one already warm for `lang` if there is one — and frees it after. A tab that
   * crashes under `fn` is replaced and `fn` tried once more on another.
   * @template T
   * @param {string} lang
   * @param {(tab: Tab) => Promise<T>} fn
   * @returns {Promise<T>}
   */
  async exec(lang, fn, retry = true) {
    if (this.closed) throw new Error('the daemon is shutting down')
    const tab = await new Promise((resolve, reject) => {
      this.waiters.push({ lang, resolve, reject })
      this.dispatch()
    })
    try {
      // Only the front tab of a window paints: a background tab's animation frames and timers are throttled,
      // and video mode waits on both (measured: 0.5 s → 3.5 s per call once a second tab opened).
      await tab.page?.bringToFront()
      return await fn(tab)
    } catch (e) {
      if (tab.state === 'dead' || isCrash(e)) {
        tab.state = 'dead'
        if (retry) {
          this.o.log(`tab ${tab.id}: crashed during a call; trying it once more on a new tab`)
          return this.exec(lang, fn, false)
        }
        throw new Error(`the Warsha tab crashed twice running this (${String(/** @type {Error} */ (e).message).slice(0, 200)})`)
      }
      throw e
    } finally {
      this.release(tab)
    }
  }

  /** @param {Tab} tab */
  release(tab) {
    tab.lastUsed = Date.now()
    if (tab.state === 'dead') {
      void this.drop(tab).then(() => this.dispatch())
      return
    }
    if (tab.loads >= this.o.recycleLoads) {
      this.o.log(`tab ${tab.id}: ${tab.loads} projects imported; wiping and reloading it`)
      void this.drop(tab).then(() => {
        if (!this.closed) this.spawn(tab.slot)
      })
      return
    }
    tab.state = 'ready'
    this.dispatch()
  }

  /** Hands free tabs to waiting calls (FIFO), preferring a tab warm for the call's language; grows the pool if calls still wait; warms idle tabs. */
  dispatch() {
    for (const w of [...this.waiters]) {
      const ready = this.tabs.filter((t) => t.state === 'ready')
      if (!ready.length) break
      const tab = ready.find((t) => t.warm.has(w.lang)) ?? ready[0]
      this.waiters.splice(this.waiters.indexOf(w), 1)
      tab.state = 'busy'
      tab.lastUsed = Date.now()
      w.resolve(tab)
    }
    if (this.waiters.length) this.grow()
    else for (const t of this.tabs) if (t.state === 'ready' && t.cold.size) void this.warmIdle(t)
  }

  /** Warms the next cold language of an idle tab; a call that arrives meanwhile waits for this one warm-up at most. @param {Tab} tab */
  async warmIdle(tab) {
    const lang = this.o.warm.find((l) => tab.cold.has(l)) ?? [...tab.cold][0]
    tab.cold.delete(lang)
    tab.state = 'warming'
    try {
      await this.warmUp(tab, lang)
      if (tab.state === 'warming') tab.state = 'ready'
    } catch {
      tab.state = 'dead'
      await this.drop(tab)
    }
    this.dispatch()
  }

  grow() {
    // One tab starts at a time. A call waiting behind a warm-up does open a second tab: re-warming Java after a Stop takes ~25 s.
    if (this.closed || this.tabs.some((t) => t.state === 'starting')) return
    const used = new Set(this.tabs.map((t) => t.slot))
    const slot = this.o.origins.findIndex((_, i) => !used.has(i))
    if (slot < 0) return
    if (this.tabs.length) {
      const mem = systemMemory()
      if (mem && mem.availableMb < this.o.minFreeMb) {
        if (Date.now() - this.lowMemNote > 60_000) {
          this.lowMemNote = Date.now()
          this.o.log(`not opening another tab: ${mem.availableMb} MB available, under the ${this.o.minFreeMb} MB floor`)
        }
        return
      }
    }
    this.spawn(slot)
  }

  /** Memory guard and idle shrink: extra tabs (never the last one) close when idle too long or when memory runs low. */
  guard() {
    if (this.closed) return
    const mem = systemMemory()
    const low = !!mem && mem.availableMb < this.o.criticalMb
    const idle = this.tabs.filter((t) => t.state === 'ready').sort((a, b) => b.slot - a.slot)
    for (const t of idle) {
      if (this.tabs.length <= 1) break
      if (low || Date.now() - t.lastUsed > this.o.shrinkMs) {
        this.o.log(`tab ${t.id}: closing (${low ? `low memory: ${mem?.availableMb} MB available` : 'idle'})`)
        void this.drop(t)
        if (low) break
      }
    }
  }

  // ---- the operations ------------------------------------------------------------------------

  /**
   * @param {Tab} tab @param {ProjectFile[]} files @param {string} name @param {string} entry
   * @param {{ stdin?: string[], timeoutMs?: number }} o
   * @returns {Promise<RunResult>}
   */
  async runIn(tab, files, name, entry, o) {
    const page = /** @type {import('playwright-core').Page} */ (tab.page)
    const lang = langOf(entry)
    const warm = tab.warm.has(lang)
    const t0 = Date.now()
    await load(page, files, { name, entry })
    tab.loads++
    const loadMs = Date.now() - t0
    const r = await runLoaded(page, { stdin: o.stdin ?? [], timeoutMs: o.timeoutMs ?? 60_000 })
    tab.runs++
    if (r.stopped) {
      // Stop replaces the engine (a fresh JVM, a fresh Python worker): it is warmed again once the tab is idle.
      for (const l of lang === 'java' ? ['java', 'junit'] : [lang]) {
        if (tab.warm.delete(l) && this.o.warm.includes(l)) tab.cold.add(l)
      }
      if (this.o.warm.includes(lang)) tab.cold.add(lang)
    } else if (r.status === 'ok' || r.status === 'failed') {
      tab.warm.add(lang)
      if (r.tests) tab.warm.add('junit')
    }
    return { entry, lang, ...r, loadMs, wallMs: Date.now() - t0, warm, tab: tab.id }
  }

  /** @param {{ files: ProjectFile[], name: string, entry: string, stdin?: string[], timeoutMs?: number }} req */
  run(req) {
    return this.exec(langOf(req.entry), (tab) => this.runIn(tab, req.files, req.name, req.entry, req))
  }

  /**
   * Every test class of every project, each run as Warsha runs a test class (Run on it), on one tab.
   * @param {{ projects: { name: string, files: ProjectFile[], tests: string[] }[], timeoutMs?: number }} req
   */
  test(req) {
    return this.exec('junit', async (tab) => {
      const out = []
      for (const p of req.projects) for (const t of p.tests) out.push({ project: p.name, ...(await this.runIn(tab, p.files, p.name, t, { timeoutMs: req.timeoutMs })) })
      return out
    })
  }

  /**
   * A picture of the IDE with the project open: as it is, after a real run (`run`), or in a video state (`state`).
   * @param {{ files: ProjectFile[], name: string, entry: string, state?: Record<string, unknown> | null, run?: boolean, stdin?: string[], timeoutMs?: number, width?: number, height?: number }} req
   */
  shot(req) {
    return this.exec(langOf(req.entry), async (tab) => {
      const page = /** @type {import('playwright-core').Page} */ (tab.page)
      /** @type {RunResult | null} */
      let run = null
      if (req.run) run = await this.runIn(tab, req.files, req.name, req.entry, req)
      else {
        await load(page, req.files, { name: req.name, entry: req.entry })
        tab.loads++
      }
      const g = this.o.geometry
      const resized = !!(req.width || req.height)
      if (resized) await page.setViewportSize({ width: req.width || g.width, height: req.height || g.height })
      try {
        const doc = req.files.find((f) => f.name === req.entry)?.content ?? ''
        // Without a run, a picture is the project as just opened: show() also clears what an earlier run in this tab left
        // in the console and the status bar. After a run, the run's own screen stays unless a state was given.
        const shown = req.state || !req.run ? await show(page, req.state ?? {}, doc) : null
        const png = await page.screenshot({ type: 'png', timeout: 30_000 })
        const vp = page.viewportSize()
        return { png: png.toString('base64'), width: vp?.width ?? g.width, height: vp?.height ?? g.height, scale: g.scale, shown, run, tab: tab.id }
      } finally {
        if (resized) await page.setViewportSize({ width: g.width, height: g.height }).catch(() => {})
      }
    })
  }

  status() {
    return {
      tabs: this.tabs.map((t) => ({
        id: t.id,
        origin: t.origin,
        state: t.state,
        warm: [...t.warm],
        runs: t.runs,
        projectsLoaded: t.loads,
        bootMs: t.bootMs,
        idleS: t.state === 'ready' ? Math.round((Date.now() - t.lastUsed) / 1000) : 0,
        ...(t.error ? { error: t.error } : {}),
      })),
      queued: this.waiters.length,
      maxTabs: this.o.origins.length,
      browser: browserMemory(this.o.profile),
      system: systemMemory(),
      ...(this.fatal ? { error: this.fatal } : {}),
    }
  }

  async close() {
    this.closed = true
    clearInterval(this.watchdog)
    for (const w of this.waiters.splice(0)) w.reject(new Error('the daemon is shutting down'))
    for (const t of this.tabs) if (t.state === 'busy' && t.page) await pressStop(t.page).catch(() => {})
    await (this.launching ?? Promise.resolve(null)).catch(() => null)
    await this.context?.close().catch(() => {})
    this.context = null
  }
}
