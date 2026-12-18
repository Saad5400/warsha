// @ts-check
/** Where the warsha CLI keeps its state, which Chromium it drives, and which checkout it builds. */
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** tools/cli/ */
export const CLI_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
/** The warsha checkout this CLI lives in (two levels up from tools/cli/). */
export const REPO_ROOT = resolve(CLI_ROOT, '..', '..')

/** State directory: the daemon's port file, its log, the Chromium profile and the cached builds. */
export function stateDir(env = process.env) {
  return env.WARSHA_CLI_HOME ? resolve(env.WARSHA_CLI_HOME) : join(env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'warsha-cli')
}

export const files = (dir = stateDir()) => ({
  dir,
  /** { pid, port, token, startedAt, … } of the running daemon; chmod 600 (it holds the token). */
  info: join(dir, 'daemon.json'),
  /** Held while a daemon starts, so two first calls at once start one daemon. */
  lock: join(dir, 'daemon.lock'),
  log: join(dir, 'daemon.log'),
  profile: join(dir, 'profile'),
  builds: join(dir, 'builds'),
})

/**
 * The Chromium to drive: $CHROME, else the newest full Chromium Playwright installed (the same choice
 * catodemy-videos' capture makes, so a screenshot here renders like a frame there), else system Chrome.
 * @returns {string | null}
 */
export function findChrome(env = process.env) {
  if (env.CHROME) return env.CHROME
  const pw = env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), '.cache', 'ms-playwright')
  try {
    const found = readdirSync(pw)
      .filter((d) => /^chromium-\d+$/.test(d))
      .sort((a, b) => Number(a.split('-')[1]) - Number(b.split('-')[1]))
      .map((d) => join(pw, d, 'chrome-linux64', 'chrome'))
      .filter((f) => existsSync(f))
    if (found.length) return found[found.length - 1]
  } catch {
    // no Playwright browsers
  }
  for (const f of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (existsSync(f)) return f
  return null
}
