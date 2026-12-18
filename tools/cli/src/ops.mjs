// @ts-check
/**
 * The four things the CLI and the MCP server both do — run, test, screenshot, status — from a project on
 * disk (paths) or given inline (files). Each is one daemon call; neither front end adds logic of its own.
 */
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { alive } from './build.mjs'
import { call, findDaemon, httpCall, readInfo } from './client.mjs'
import { langOf, readProject, readProjects, resolveEntry, testClasses } from './project.mjs'

/** @typedef {import('./project.mjs').ProjectFile} ProjectFile */
/** @typedef {import('./tab.mjs').RunResult} RunResult */
/**
 * @typedef {object} Source
 * @property {string[]} [paths]   a folder, or files (the folder or their common folder is the project root)
 * @property {ProjectFile[]} [files]  or the files themselves
 * @property {string} [name]      the project's name in Warsha
 */
/** @typedef {{ onStart?: (log: string) => void }} CallOptions */

/** @param {Source} s */
function source(s) {
  if (s.files?.length) return { root: null, name: s.name ?? 'project', files: s.files.map((f) => ({ name: String(f.name), content: String(f.content) })), skipped: [] }
  const p = readProject(s.paths ?? [])
  return { root: p.root, name: s.name ?? basename(p.root), files: p.files, skipped: p.skipped }
}

/** A program's input, as lines handed over one per prompt. @param {string | string[] | undefined} stdin */
export function stdinLines(stdin) {
  if (stdin === undefined) return []
  if (Array.isArray(stdin)) return stdin.map(String)
  const lines = stdin.replace(/\r\n/g, '\n').split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

/**
 * Runs a project in Warsha (Run on its entry) and returns the console transcript.
 * @param {Source & { entry?: string, stdin?: string | string[], timeoutS?: number }} req @param {CallOptions} [o]
 * @returns {Promise<RunResult & { skipped: { path: string, reason: string }[] }>}
 */
export async function runCode(req, o) {
  const p = source(req)
  const entry = resolveEntry(p.files, req.entry)
  const r = await call('POST', '/run', { files: p.files, name: p.name, entry, stdin: stdinLines(req.stdin), timeoutMs: (req.timeoutS ?? 60) * 1000 }, { ...o, lang: langOf(entry) })
  return { ...r, skipped: p.skipped }
}

/**
 * Runs every JUnit test class (Warsha runs a test class when it is Run). A folder of sub-folders is a
 * folder of projects, each imported on its own (project.mjs readProjects).
 * @param {Source & { timeoutS?: number }} req @param {CallOptions} [o]
 */
export async function runTests(req, o) {
  const projects = req.files?.length ? [source(req)] : readProjects(req.paths ?? []).map((p) => ({ root: p.root, name: basename(p.root), files: p.files, skipped: p.skipped }))
  const jobs = projects.map((p) => ({ name: p.name, files: p.files, tests: testClasses(p.files) })).filter((p) => p.tests.length)
  if (!jobs.length) throw new Error('no JUnit test classes found (a .java file with @Test and an org.junit import, and no main)')
  /** @type {(RunResult & { project: string })[]} */
  const results = await call('POST', '/test', { projects: jobs, timeoutMs: (req.timeoutS ?? 120) * 1000 }, { ...o, lang: 'junit' })
  return summarize(results)
}

/** @param {(RunResult & { project: string })[]} results */
export function summarize(results) {
  const reports = results.map((r) => /** @type {{ passed: number, failed: number, skipped: number } | null} */ (r.tests))
  const total = { classes: results.length, passed: 0, failed: 0, skipped: 0 }
  for (const t of reports) if (t) { total.passed += t.passed; total.failed += t.failed; total.skipped += t.skipped }
  const junit = reports.some(Boolean)
  return {
    ok: junit && results.every((r, i) => reports[i] && reports[i].failed === 0 && !r.stopped && r.exitCode === 0),
    junit,
    ...(junit ? {} : { note: 'This Warsha build ran no JUnit test: test classes need a build that runs JUnit (Warsha main since #51); `warsha status` shows which build the daemon serves, and `warsha stop` makes the next call serve this checkout.' }),
    total,
    results,
  }
}

/**
 * A PNG of the IDE with the project open — as opened, after a real run (`run`), or in a video state (`state`, see VideoState in app/src/videoMode.ts).
 * @param {Source & { entry?: string, state?: Record<string, unknown> | null, run?: boolean, stdin?: string | string[], timeoutS?: number, width?: number, height?: number }} req @param {CallOptions} [o]
 * @returns {Promise<{ png: string, width: number, height: number, scale: number, shown: unknown, run: RunResult | null, tab: number, entry: string }>}
 */
export async function screenshot(req, o) {
  const p = source(req)
  const entry = resolveEntry(p.files, req.entry)
  const r = await call('POST', '/shot', { files: p.files, name: p.name, entry, state: req.state ?? null, run: !!req.run, stdin: stdinLines(req.stdin), timeoutMs: (req.timeoutS ?? 60) * 1000, width: req.width, height: req.height }, { ...o, lang: langOf(entry) })
  return { ...r, entry }
}

/** The daemon's state; never starts it. */
export async function status() {
  const d = await findDaemon()
  if (!d) return { running: false }
  return { running: true, ...(await httpCall(d, 'GET', '/status')) }
}

/**
 * Whether `pid` is a warsha daemon: daemon.json outlives a daemon that was killed (earlyoom), and its pid
 * may since belong to another program, which must never get the SIGTERM.
 * @param {number} pid
 */
export function isDaemon(pid) {
  try {
    const argv = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')
    return argv.some((a) => /(^|\/)warsha(\.mjs)?$/.test(a)) && argv.includes('serve')
  } catch {
    // no /proc (not Linux): trust the pid as before
    return process.platform !== 'linux'
  }
}

/** Stops the daemon if it runs. @returns {Promise<{ stopped: boolean, pid?: number }>} */
export async function stopDaemon() {
  const d = await findDaemon()
  if (!d) {
    // A daemon that no longer answers is stopped by its pid (never by name: other Chromes run here).
    const stale = readInfo()
    if (stale && alive(stale.pid) && isDaemon(stale.pid)) {
      process.kill(stale.pid, 'SIGTERM')
      return { stopped: true, pid: stale.pid }
    }
    return { stopped: false }
  }
  await httpCall(d, 'POST', '/stop').catch(() => {})
  for (let i = 0; i < 50; i++) {
    try {
      process.kill(d.pid, 0)
    } catch {
      return { stopped: true, pid: d.pid }
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  process.kill(d.pid, 'SIGTERM')
  return { stopped: true, pid: d.pid }
}
