// @ts-check
/**
 * `warsha serve`: the daemon. It serves a local build of Warsha, keeps a pool of warm Warsha tabs in one
 * headless Chromium (pool.mjs), and answers the CLI and the MCP server on a local HTTP port with a
 * per-start token. It writes <state>/daemon.json for clients to find it, and exits on `warsha stop`,
 * SIGTERM, or after `idleMinutes` with no call.
 */
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdirSync, rmSync, writeFileSync, chmodSync, existsSync, readFileSync } from 'node:fs'
import { ensureBuild, killBuilds } from './build.mjs'
import { files as stateFiles, findChrome, REPO_ROOT } from './paths.mjs'
import { Pool } from './pool.mjs'
import { createStaticServer } from './static.mjs'

/**
 * @typedef {object} ServeOptions
 * @property {number} tabs
 * @property {number} idleMinutes
 * @property {string} repo
 * @property {string} [dist]
 * @property {string[]} warm
 * @property {number} minFreeMb
 * @property {number} criticalMb
 * @property {number} portBase  tab slot i serves on 127.0.0.1:(portBase + i), so a restarted daemon has the same origins (and their caches)
 * @property {{ width: number, height: number, scale: number, font: number, consoleFont: number }} geometry
 */

/**
 * The warm-up order with the language of the call that started the daemon first, so that call waits for
 * one engine, not all of them.
 * @param {string[]} warm @param {string | undefined} first
 */
export function firstFirst(warm, first) {
  if (!first || !warm.includes(first)) return warm
  return [first, ...warm.filter((l) => l !== first)]
}

/** Settings from the environment (what an auto-started daemon gets), each overridable by a `warsha serve` flag. */
export function serveDefaults(env = process.env) {
  const num = (/** @type {string | undefined} */ v, /** @type {number} */ d) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d)
  const font = num(env.WARSHA_FONT, 26)
  return /** @type {ServeOptions} */ ({
    tabs: Math.max(1, Math.min(4, num(env.WARSHA_TABS, 2))),
    idleMinutes: num(env.WARSHA_IDLE_MINUTES, 30),
    repo: env.WARSHA_REPO || REPO_ROOT,
    dist: env.WARSHA_DIST || undefined,
    warm: firstFirst((env.WARSHA_WARM ?? 'java,junit,python').split(',').map((s) => s.trim()).filter(Boolean), env.WARSHA_FIRST),
    portBase: num(env.WARSHA_PORT_BASE, 47310),
    minFreeMb: num(env.WARSHA_MIN_FREE_MB, 3500),
    criticalMb: num(env.WARSHA_CRITICAL_MB, 2000),
    // The video's Warsha window (catodemy-videos capture): 827×685 CSS px at 1.5×, editor font 26, console 23.
    geometry: { width: num(env.WARSHA_WIDTH, 827), height: num(env.WARSHA_HEIGHT, 685), scale: num(env.WARSHA_SCALE, 1.5), font, consoleFont: +(font * 34.5 / 39).toFixed(2) },
  })
}

/** @param {import('node:http').Server} s @param {number} [port] @returns {Promise<number>} */
const listen = (s, port = 0) =>
  new Promise((res, rej) => {
    s.once('error', rej)
    s.listen(port, '127.0.0.1', () => res(/** @type {import('node:net').AddressInfo} */ (s.address()).port))
  })

/** @param {import('node:http').IncomingMessage} req @returns {Promise<any>} */
async function body(req) {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const text = Buffer.concat(chunks).toString('utf8')
  return text ? JSON.parse(text) : {}
}

/**
 * The control API, separate from the browser so it can be tested with a stand-in pool.
 * @param {{ token: string, pool: () => Promise<Pick<Pool, 'run' | 'test' | 'shot' | 'status'>>, info: () => object, onActivity: (delta: number) => void, onStop: () => void }} o
 */
export function createControlServer(o) {
  const server = createServer(async (req, res) => {
    const send = (/** @type {number} */ code, /** @type {unknown} */ data) => {
      const s = JSON.stringify(data)
      res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s) }).end(s)
    }
    if (req.headers['x-warsha-token'] !== o.token) return send(401, { error: 'bad token' })
    const url = new URL(req.url ?? '/', 'http://x').pathname
    // Only work counts as activity: polling /status must not keep an idle daemon alive.
    const work = req.method === 'POST' && ['/run', '/test', '/shot'].includes(url)
    if (work) o.onActivity(+1)
    try {
      if (req.method === 'GET' && url === '/health') return send(200, { ok: true, ...o.info() })
      if (req.method === 'GET' && url === '/status') {
        const pool = await o.pool().catch(() => null)
        return send(200, { ...o.info(), ...(pool ? pool.status() : {}) })
      }
      if (req.method === 'POST' && url === '/stop') {
        send(200, { ok: true })
        o.onStop()
        return
      }
      if (work) {
        const input = await body(req)
        const pool = await o.pool()
        const result = url === '/run' ? await pool.run(input) : url === '/test' ? await pool.test(input) : await pool.shot(input)
        return send(200, result)
      }
      send(404, { error: `no such call: ${req.method} ${url}` })
    } catch (e) {
      send(500, { error: String(/** @type {Error} */ (e)?.message ?? e) })
    } finally {
      if (work) o.onActivity(-1)
    }
  })
  // Calls wait for a build and a JVM; never cut them off.
  server.requestTimeout = 0
  server.headersTimeout = 0
  server.keepAliveTimeout = 5000
  return server
}

/** Runs the daemon until it stops. @param {ServeOptions} opts */
export async function serve(opts) {
  const sf = stateFiles()
  mkdirSync(sf.dir, { recursive: true })
  const log = (/** @type {string} */ line) => process.stdout.write(`[${new Date().toISOString()}] ${line}\n`)
  const token = randomBytes(24).toString('hex')
  const startedAt = Date.now()
  /** @type {'building' | 'launching' | 'running' | 'failed' | 'stopping'} */
  let phase = 'building'
  /** @type {string | null} */
  let error = null
  /** @type {{ dir: string, key: string, built: boolean, ms: number } | null} */
  let build = null
  /** @type {string[]} */
  let origins = []
  let inflight = 0
  let lastActivity = Date.now()

  /** @type {(p: Pool) => void} */
  let poolReady = () => {}
  /** @type {(e: Error) => void} */
  let poolFailed = () => {}
  /** @type {Promise<Pool>} */
  const poolP = new Promise((res, rej) => {
    poolReady = res
    poolFailed = rej
  })
  poolP.catch(() => {})
  /** @type {Pool | null} */
  let pool = null
  /** @type {import('node:http').Server[]} */
  const statics = []

  const info = () => ({
    pid: process.pid,
    phase,
    ...(error ? { error } : {}),
    startedAt: new Date(startedAt).toISOString(),
    uptimeS: Math.round((Date.now() - startedAt) / 1000),
    build: build ? { key: build.key, dir: build.dir, builtNow: build.built, buildMs: build.ms } : null,
    repo: opts.dist ? null : opts.repo,
    urls: origins.map((o) => `${o}/?video=1`),
    idleMinutes: opts.idleMinutes,
    idleS: inflight ? 0 : Math.round((Date.now() - lastActivity) / 1000),
    geometry: opts.geometry,
    log: sf.log,
  })

  let stopping = false
  const stop = async (/** @type {string} */ why) => {
    if (stopping) return
    stopping = true
    phase = 'stopping'
    log(`stopping: ${why}`)
    try {
      if (existsSync(sf.info) && JSON.parse(readFileSync(sf.info, 'utf8')).pid === process.pid) rmSync(sf.info, { force: true })
    } catch {
      // not ours
    }
    killBuilds()
    await pool?.close().catch(() => {})
    for (const s of statics) s.close()
    control.close()
    setTimeout(() => process.exit(0), 200).unref()
  }

  const control = createControlServer({
    token,
    pool: () => poolP,
    info,
    onActivity: (d) => {
      inflight += d
      lastActivity = Date.now()
    },
    onStop: () => void stop('asked to stop'),
  })
  const port = await listen(control)
  writeFileSync(sf.info, JSON.stringify({ pid: process.pid, port, token, startedAt: new Date(startedAt).toISOString() }) + '\n', { mode: 0o600 })
  chmodSync(sf.info, 0o600)
  rmSync(sf.lock, { force: true })
  log(`warsha daemon ${process.pid} listening on 127.0.0.1:${port}`)

  for (const sig of /** @type {const} */ (['SIGTERM', 'SIGINT', 'SIGHUP'])) process.on(sig, () => void stop(sig))
  const idle = setInterval(() => {
    if (!inflight && opts.idleMinutes > 0 && Date.now() - lastActivity > opts.idleMinutes * 60_000) void stop(`idle for ${opts.idleMinutes} min`)
  }, 15_000)
  idle.unref()

  try {
    build = await ensureBuild({ repo: opts.repo, buildsDir: sf.builds, dist: opts.dist, log })
    for (let i = 0; i < opts.tabs; i++) {
      const s = createStaticServer(build.dir)
      // A fixed port per slot keeps the origin (and the runtime caches the profile holds for it) across restarts.
      const port = await listen(s, opts.portBase + i).catch(() => listen(s))
      origins.push(`http://127.0.0.1:${port}`)
      statics.push(s)
    }
    log(`serving ${build.dir} on ${origins.join(', ')}`)
    phase = 'launching'
    const chrome = findChrome()
    if (!chrome) throw new Error('no Chromium found: set CHROME, or install one with `npx playwright install chromium`')
    pool = new Pool({
      chrome,
      profile: sf.profile,
      origins,
      warm: opts.warm,
      junit: existsSync(`${build.dir}/warsha-junit.jar`),
      minFreeMb: opts.minFreeMb,
      criticalMb: opts.criticalMb,
      shrinkMs: 10 * 60_000,
      recycleLoads: 300,
      geometry: opts.geometry,
      log,
    })
    pool.start()
    phase = 'running'
    poolReady(pool)
  } catch (e) {
    phase = 'failed'
    error = String(/** @type {Error} */ (e)?.message ?? e)
    log(`failed: ${error}`)
    poolFailed(new Error(error))
    // Stay up a little so the client that started us can read why, then go.
    setTimeout(() => void stop('could not start'), 30_000).unref()
  }
}
