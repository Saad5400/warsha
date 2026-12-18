// @ts-check
/**
 * A project on disk → the files Warsha imports. Pure file reading and naming: no browser, no daemon.
 * Shared by the CLI and the MCP server, so both see a folder the same way.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

/** @typedef {{ name: string, content: string }} ProjectFile */
/** @typedef {{ root: string, files: ProjectFile[], skipped: { path: string, reason: string }[] }} Project */

/** Folders that are never part of what a student would import. */
const SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', 'target', 'build', 'dist', 'out', 'bin', 'obj', '.idea', '.vscode', '.gradle', '.pytest_cache', '.mypy_cache'])
const SKIP_FILE = /(^\.|\.(class|pyc|pyo|o|so|dll|exe|jar|zip|png|jpe?g|gif|webp|pdf|mp4|mp3|wav)$)/i
export const LIMITS = { files: 500, fileBytes: 2 * 1024 * 1024, totalBytes: 8 * 1024 * 1024 }

/**
 * Reads the given paths (one folder, or files, or a mix) as one project. Names are relative to the
 * folder given, or to the files' common folder, with `/` separators — the paths Warsha shows.
 * @param {string[]} paths
 * @returns {Project}
 */
export function readProject(paths) {
  if (!paths.length) throw new Error('no files given: pass a folder or files')
  const abs = paths.map((p) => resolve(p))
  for (const p of abs) statSync(p) // throws ENOENT with the path in it
  const root = abs.length === 1 && statSync(abs[0]).isDirectory() ? abs[0] : commonDir(abs)
  /** @type {string[]} */
  const found = []
  for (const p of abs) statSync(p).isDirectory() ? walk(p, found) : found.push(p)
  /** @type {Project} */
  const project = { root, files: [], skipped: [] }
  let total = 0
  for (const p of [...new Set(found)].sort()) {
    const name = relative(root, p).split(sep).join('/')
    const size = statSync(p).size
    if (project.files.length >= LIMITS.files) { project.skipped.push({ path: name, reason: `more than ${LIMITS.files} files` }); continue }
    if (size > LIMITS.fileBytes) { project.skipped.push({ path: name, reason: 'larger than 2 MB' }); continue }
    if (total + size > LIMITS.totalBytes) { project.skipped.push({ path: name, reason: 'the project passed 8 MB' }); continue }
    const buf = readFileSync(p)
    if (buf.subarray(0, 8192).includes(0)) { project.skipped.push({ path: name, reason: 'binary' }); continue }
    total += size
    project.files.push({ name, content: buf.toString('utf8') })
  }
  if (!project.files.length) throw new Error(`no text files to import under ${root}`)
  return project
}

/** @param {string} dir @param {string[]} out */
function walk(dir, out) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      if (!SKIP_DIRS.has(ent.name) && !ent.name.startsWith('.')) walk(join(dir, ent.name), out)
    } else if (ent.isFile() && !SKIP_FILE.test(ent.name)) out.push(join(dir, ent.name))
  }
}

/** @param {string[]} abs */
function commonDir(abs) {
  let dir = statSync(abs[0]).isDirectory() ? abs[0] : dirname(abs[0])
  while (!abs.every((p) => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep))) dir = dirname(dir)
  return dir
}

/**
 * `warsha test <dir>`: a folder that holds no file of its own but sub-folders that do is a folder of
 * projects (lab answers, one per exercise), and each sub-folder is imported on its own, so two
 * exercises that both declare `class Calculator` never meet. Any other folder is one project.
 * @param {string[]} paths
 * @returns {Project[]}
 */
export function readProjects(paths) {
  if (paths.length === 1 && statSync(resolve(paths[0])).isDirectory()) {
    const dir = resolve(paths[0])
    const ents = readdirSync(dir, { withFileTypes: true })
    const ownFiles = ents.some((e) => e.isFile() && !SKIP_FILE.test(e.name))
    const subs = ents.filter((e) => e.isDirectory() && !SKIP_DIRS.has(e.name) && !e.name.startsWith('.')).map((e) => join(dir, e.name)).sort()
    if (!ownFiles && subs.length) {
      /** @type {Project[]} */
      const out = []
      for (const s of subs) {
        try {
          out.push(readProject([s]))
        } catch {
          // an empty sub-folder is not a project
        }
      }
      if (out.length) return out
    }
  }
  return [readProject(paths)]
}

const JAVA_MAIN = /public\s+static\s+void\s+main\s*\(/
const JAVA_TEST = /@(Test|ParameterizedTest|RepeatedTest|TestFactory)\b/
const JAVA_JUNIT = /\borg\.junit\b/
const CSHARP_MAIN = /\bstatic\s+(?:async\s+)?(?:void|int|Task(?:<\s*int\s*>)?)\s+Main\s*\(/
const C_MAIN = /\b(?:int|void)\s+main\s*\(/
const SCRIPT = /\.(m?js|jsx|tsx?)$/i

/** A JUnit test class: Run on it runs its tests (Warsha main since #51). @param {ProjectFile} f */
export const isTestClass = (f) => f.name.endsWith('.java') && !JAVA_MAIN.test(f.content) && JAVA_TEST.test(f.content) && JAVA_JUNIT.test(f.content)

/** @param {ProjectFile[]} files */
export const testClasses = (files) => files.filter(isTestClass).map((f) => f.name).sort(byDepthThenName)

/**
 * The file to open, when none is named: the order Warsha's own Run picks its target in
 * (app/src/runtime/index.ts entryCandidates) — a Java main, a JUnit test class, main.py, a top-level .py,
 * a C# Main, a C main, index.html, a script. Warsha still decides: Run starts the open file only if it
 * is runnable, else its own first candidate.
 * @param {ProjectFile[]} files
 * @returns {string}
 */
export function pickEntry(files) {
  const names = (/** @type {(f: ProjectFile) => boolean} */ test) => files.filter(test).map((f) => f.name).sort(byDepthThenName)
  const base = (/** @type {string} */ n) => n.slice(n.lastIndexOf('/') + 1).toLowerCase()
  const cs = names((f) => f.name.endsWith('.cs'))
  const c = names((f) => f.name.endsWith('.c'))
  const order = [
    ...names((f) => f.name.endsWith('.java') && JAVA_MAIN.test(f.content)),
    ...testClasses(files),
    ...names((f) => base(f.name) === 'main.py' || base(f.name) === '__main__.py'),
    ...names((f) => f.name.endsWith('.py') && !f.name.includes('/')),
    ...names((f) => f.name.endsWith('.cs') && (CSHARP_MAIN.test(f.content) || base(f.name) === 'program.cs')),
    ...(cs.length === 1 ? cs : []),
    ...names((f) => f.name.endsWith('.c') && C_MAIN.test(f.content)),
    ...(c.length === 1 ? c : []),
    ...names((f) => base(f.name) === 'index.html'),
    ...names((f) => /\.html?$/i.test(f.name)),
    ...names((f) => SCRIPT.test(f.name) && /^(main|index)\./.test(base(f.name))),
    ...names((f) => SCRIPT.test(f.name)),
    ...names((f) => f.name.endsWith('.ipynb')),
  ]
  return order[0] ?? files[0].name
}

/**
 * The entry the caller named, matched against the project's names: exactly, or by file name when only
 * one file has it (`--entry Main.java` for src/Main.java).
 * @param {ProjectFile[]} files
 * @param {string | undefined} wanted
 */
export function resolveEntry(files, wanted) {
  if (!wanted) return pickEntry(files)
  const w = wanted.split(sep).join('/').replace(/^\.\//, '')
  if (files.some((f) => f.name === w)) return w
  const byBase = files.filter((f) => basename(f.name) === basename(w))
  if (byBase.length === 1) return byBase[0].name
  throw new Error(byBase.length ? `--entry ${wanted} matches several files: ${byBase.map((f) => f.name).join(', ')}` : `--entry ${wanted} is not in the project (${files.map((f) => f.name).join(', ')})`)
}

/** The language Warsha runs a file with (for choosing a tab that is already warm for it). @param {string} entry */
export function langOf(entry) {
  const ext = entry.slice(entry.lastIndexOf('.') + 1).toLowerCase()
  return ({ java: 'java', py: 'python', ipynb: 'python', cs: 'csharp', c: 'c', h: 'c' })[ext] ?? 'web'
}

/** @param {string} a @param {string} b */
function byDepthThenName(a, b) {
  const d = a.split('/').length - b.split('/').length
  return d || a.localeCompare(b)
}
