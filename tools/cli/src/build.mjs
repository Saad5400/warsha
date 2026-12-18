// @ts-check
/**
 * The Warsha the daemon serves: a production build of a checkout (`npm run build` in app/, the same
 * build the deploy and the QA suites use — never the dev server, never warsha.sb.sa), made once per
 * commit and kept under <state>/builds/<key>/.
 */
import { spawn, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

/** Builds kept on disk (each is ~100 MB); older ones are deleted after a new build. */
export const KEEP_BUILDS = 2
/** What a build is made of: a change anywhere else (docs, tools/) does not need a rebuild. */
const INPUTS = ['app', 'runtimes', 'docs/design']

/**
 * The cache key of a checkout: its commit, plus a hash of uncommitted changes to the build's inputs.
 * @param {string} repo
 */
export function buildKey(repo) {
  const git = (/** @type {string[]} */ ...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  const sha = git('rev-parse', 'HEAD').trim().slice(0, 12)
  const status = git('status', '--porcelain', '--', ...INPUTS)
  if (!status.trim()) return sha
  const h = createHash('sha1').update(git('diff', 'HEAD', '--', ...INPUTS))
  for (const line of status.split('\n').filter((l) => l.startsWith('??'))) {
    const p = join(repo, line.slice(3))
    try {
      h.update(line).update(String(statSync(p).mtimeMs))
    } catch {
      h.update(line)
    }
  }
  return `${sha}-dirty-${h.digest('hex').slice(0, 8)}`
}

/**
 * The build to serve: `dist` as given, or the cached build of `repo`, building it first if needed.
 * @param {{ repo: string, buildsDir: string, dist?: string, log?: (line: string) => void }} o
 * @returns {Promise<{ dir: string, key: string, built: boolean, ms: number }>}
 */
export async function ensureBuild(o) {
  const log = o.log ?? (() => {})
  const t0 = Date.now()
  if (o.dist) {
    const dir = resolve(o.dist)
    if (!existsSync(join(dir, 'index.html'))) throw new Error(`--dist ${dir} has no index.html`)
    return { dir, key: `dist:${dir}`, built: false, ms: 0 }
  }
  const repo = resolve(o.repo)
  const key = buildKey(repo)
  const dir = join(o.buildsDir, key)
  if (existsSync(join(dir, 'index.html'))) return { dir, key, built: false, ms: 0 }
  const app = join(repo, 'app')
  if (!existsSync(join(app, 'node_modules', '.bin', 'vite')))
    throw new Error(`${app}/node_modules is missing: run \`npm ci\` in ${app} first (or hard-link one: cp -al <other checkout>/app/node_modules ${app}/)`)
  const tmp = `${dir}.tmp-${process.pid}`
  rmSync(tmp, { recursive: true, force: true })
  log(`building Warsha ${key} (npm run build in ${app}) …`)
  await new Promise((res, rej) => {
    // Its own process group, so a daemon that stops mid-build takes npm, vite and the asset scripts with it (killBuilds).
    const p = spawn('npm', ['run', 'build', '--', '--outDir', tmp, '--emptyOutDir'], { cwd: app, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' } })
    if (p.pid) building.add(p.pid)
    p.on('close', () => p.pid && building.delete(p.pid))
    /** @type {string[]} */
    const tail = []
    const keep = (/** @type {Buffer} */ b) => {
      for (const l of b.toString().split('\n')) if (l.trim()) { tail.push(l); if (tail.length > 40) tail.shift() }
    }
    p.stdout.on('data', keep)
    p.stderr.on('data', keep)
    p.on('error', rej)
    p.on('close', (code) => (code === 0 ? res(undefined) : rej(new Error(`the Warsha build failed (exit ${code}):\n${tail.join('\n')}`))))
  }).catch((e) => {
    rmSync(tmp, { recursive: true, force: true })
    throw e
  })
  renameSync(tmp, dir)
  pruneBuilds(o.buildsDir, key)
  const ms = Date.now() - t0
  log(`built ${key} in ${(ms / 1000).toFixed(1)} s`)
  return { dir, key, built: true, ms }
}

/** Process groups of builds under way. */
const building = new Set()

/** Stops every build under way (the whole process group of each): a daemon that stops never leaves one running. */
export function killBuilds() {
  for (const pid of building) {
    try {
      process.kill(-pid, 'SIGTERM')
    } catch {
      // already gone
    }
  }
  building.clear()
}

/** Deletes all but the newest KEEP_BUILDS builds (and any half-made one). @param {string} buildsDir @param {string} keep */
export function pruneBuilds(buildsDir, keep) {
  if (!existsSync(buildsDir)) return
  const all = readdirSync(buildsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => ({ name: e.name, path: join(buildsDir, e.name), mtime: statSync(join(buildsDir, e.name)).mtimeMs }))
  for (const b of all.filter((b) => /\.tmp-\d+$/.test(b.name))) {
    const pid = Number(b.name.split('.tmp-')[1])
    if (pid !== process.pid && !alive(pid)) rmSync(b.path, { recursive: true, force: true })
  }
  const done = all.filter((b) => !/\.tmp-\d+$/.test(b.name)).sort((a, b) => b.mtime - a.mtime)
  for (const b of done.filter((b) => b.name !== keep).slice(KEEP_BUILDS - 1)) rmSync(b.path, { recursive: true, force: true })
}

/** @param {number} pid */
export function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === 'EPERM'
  }
}
