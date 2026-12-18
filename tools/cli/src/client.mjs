// @ts-check
/**
 * Talking to the daemon: find it from <state>/daemon.json, start it if it is not running (the first call
 * of a session does this), and make calls. The CLI and the MCP server both go through here.
 */
import { spawn } from 'node:child_process'
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { alive } from './build.mjs'
import { CLI_ROOT, files as stateFiles } from './paths.mjs'

/** @typedef {{ pid: number, port: number, token: string }} DaemonInfo */
/** @typedef {{ onStart?: (log: string) => void, lang?: string }} StartOptions  `lang`: the call's language, warmed first by a daemon this call starts */

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms))

/** @returns {DaemonInfo | null} */
export function readInfo(sf = stateFiles()) {
  try {
    const i = JSON.parse(readFileSync(sf.info, 'utf8'))
    return i && typeof i.port === 'number' && typeof i.token === 'string' ? i : null
  } catch {
    return null
  }
}

/**
 * One HTTP call to the daemon. No client-side timeout: a call can wait for a build and a cold JVM.
 * @param {DaemonInfo} info @param {'GET' | 'POST'} method @param {string} path @param {unknown} [payload]
 * @returns {Promise<any>}
 */
export function httpCall(info, method, path, payload) {
  return new Promise((resolve, reject) => {
    const data = payload === undefined ? undefined : JSON.stringify(payload)
    const req = request(
      { host: '127.0.0.1', port: info.port, method, path, headers: { 'x-warsha-token': info.token, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } },
      (res) => {
        const chunks = /** @type {Buffer[]} */ ([])
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          let json
          try {
            json = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          } catch {
            return reject(new Error(`the daemon answered ${res.statusCode} with no JSON`))
          }
          if ((res.statusCode ?? 500) >= 400) reject(new Error(json?.error ?? `the daemon answered ${res.statusCode}`))
          else resolve(json)
        })
      },
    )
    req.on('error', reject)
    if (data) req.write(data)
    req.end()
  })
}

/** The running daemon, if one answers. @returns {Promise<DaemonInfo | null>} */
export async function findDaemon(sf = stateFiles()) {
  const info = readInfo(sf)
  if (!info || !alive(info.pid)) return null
  try {
    await httpCall(info, 'GET', '/health')
    return info
  } catch {
    return null
  }
}

/**
 * The daemon, started if needed (detached, logging to <state>/daemon.log). Two callers starting it at once
 * start one: the first takes <state>/daemon.lock, the other waits for daemon.json.
 * @param {StartOptions} [o]
 * @returns {Promise<DaemonInfo>}
 */
export async function ensureDaemon(o = {}) {
  const sf = stateFiles()
  mkdirSync(sf.dir, { recursive: true })
  const t0 = Date.now()
  /** @type {number | null} */
  let started = null
  while (Date.now() - t0 < 90_000) {
    const found = await findDaemon(sf)
    if (found) return found
    if (started !== null && !alive(started)) throw new Error(`the warsha daemon exited while starting:\n${tail(sf.log)}`)
    if (started === null) {
      let fd
      try {
        fd = openSync(sf.lock, 'wx')
      } catch {
        // Someone else is starting it; a lock left by a dead starter (or older than 2 min) is taken over.
        const holder = Number(readFileSafe(sf.lock)) || 0
        if (!alive(holder) || Date.now() - mtime(sf.lock) > 120_000) rmSync(sf.lock, { force: true })
        await sleep(200)
        continue
      }
      const log = openSync(sf.log, 'a')
      const child = spawn(process.execPath, [join(CLI_ROOT, 'bin', 'warsha.mjs'), 'serve'], { detached: true, stdio: ['ignore', log, log], env: { ...process.env, ...(o.lang ? { WARSHA_FIRST: o.lang } : {}) } })
      closeSync(log)
      child.unref()
      started = child.pid ?? null
      writeSync(fd, String(started))
      closeSync(fd)
      o.onStart?.(sf.log)
    }
    await sleep(200)
  }
  throw new Error(`the warsha daemon did not start within 90 s; see ${sf.log}`)
}

/** A call to the daemon, starting it first if needed. @param {'GET' | 'POST'} method @param {string} path @param {unknown} [payload] @param {StartOptions} [o] */
export async function call(method, path, payload, o) {
  return httpCall(await ensureDaemon(o), method, path, payload)
}

/** @param {string} p */
function readFileSafe(p) {
  try {
    return readFileSync(p, 'utf8')
  } catch {
    return ''
  }
}
/** @param {string} p */
function mtime(p) {
  try {
    return statSync(p).mtimeMs
  } catch {
    return 0
  }
}
/** The end of the daemon's log, for an error message. @param {string} p */
export function tail(p, lines = 15) {
  return readFileSafe(p).trimEnd().split('\n').slice(-lines).join('\n')
}
