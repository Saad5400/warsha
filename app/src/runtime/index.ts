import { nativeBuild } from '../mobile'
import type { NotebookKernel, Runtime, SourceFile } from './types'
import { PythonRuntime } from '../../../runtimes/python/src'
import { JavaRuntime } from '../../../runtimes/java/src'
import { CSharpRuntime } from '../../../runtimes/csharp/src'
import { ClangRuntime } from '../../../runtimes/clang/src'
import { WebRuntime } from './web'
import { JsRuntime } from './js'
import { assetUrl } from './assetUrl'
import { reportError } from '../analytics'
import { languages } from '../languages'

import { langForPath, SCRIPT_RE, type LangId } from './langForPath'

export { langForPath, type LangId }

const pythonOptions = nativeBuild ? { indexURL: assetUrl('pyodide/') } : {}

/**
 * Maps a language to its engine (one instance each, reused across runs). Java
 * needs a classic worker for CheerpJ but Vite's `worker.format` is global, so
 * Java's worker bypasses Vite's pipeline (staged to public/ by `npm run assets`);
 * see INTEGRATION.md §2.
 */
const registry: Record<LangId, Runtime> = {
  java: new JavaRuntime({
    workerUrl: assetUrl('warsha-jvm.worker.js'),
    loadJavaParser: () => import('../actions/generate').then((m) => m.loadJavaParser()),
    // Engine failures are Warsha's bugs, not the student's: send them where we can read them.
    onIncident: ({ kind, message, source, phase, recovered }) =>
      reportError('runtime-crash', { lang: 'java', message, source, phase: `${kind}-${phase}${recovered ? '-recovered' : ''}` }),
  }),
  python: new PythonRuntime(pythonOptions),
  // .NET-wasm + Roslyn; module worker loaded by URL (not bundled) so its relative
  // dotnet.js import resolves. See runtimes/csharp/INTEGRATION.md.
  csharp: new CSharpRuntime({ workerUrl: assetUrl('warsha-dotnet/dotnet.worker.js') }),
  // clang-wasm compiles in a module worker, which then runs the WASIX output
  // under a WASI shim so stdin can block (interactive scanf). See runtimes/clang/INTEGRATION.md.
  c: new ClangRuntime({ workerUrl: assetUrl('warsha-clang.worker.js') }),
  // First-party: `web` renders into the preview iframe, `js` runs headless like
  // Node. Both are free until TS or cross-file imports pull in esbuild on demand.
  web: new WebRuntime(),
  js: new JsRuntime(),
}

/**
 * The notebook kernel: a SECOND Python engine, booted only when a notebook runs
 * a cell. Kept apart from `registry.python` on purpose — Stop on a program
 * terminates that worker, which must never wipe a notebook's variables, and a
 * long cell must never block Run. The cost (a second Pyodide heap) is paid only
 * by a session that uses both.
 */
const notebookKernel = new PythonRuntime({ ...pythonOptions, kernel: true })

/** The kernel for a notebook file, by its language. Every notebook Warsha opens is Python today. */
export function kernelFor(notebookPath: string): NotebookKernel | null {
  return /\.ipynb$/i.test(notebookPath) ? notebookKernel : null
}

export function runtimeFor(entryPath: string): Runtime | null {
  const lang = langForPath(entryPath)
  return lang ? registry[lang] : null
}

/** True when the entry's engine draws the preview surface rather than the
 *  console — i.e. the shell should show the iframe. */
export function isPreviewEntry(entryPath: string | null | undefined): boolean {
  return !!entryPath && runtimeFor(entryPath)?.kind === 'preview'
}

/** Terminates every engine worker on page unload, so a backgrounded tab doesn't hold a JVM+CPython heap against iPad memory pressure. Not called on language switch — a Java re-warm costs 7–20s. */
export function disposeRuntimes(): void {
  for (const runtime of [...Object.values(registry), notebookKernel]) {
    try {
      runtime.dispose?.()
    } catch {
      /* nothing useful to do while the page is closing */
    }
  }
}

/**
 * The language's own name for a sentence ("Downloading Python"), from the one
 * extension map above and the picker's labels. Null for a web page and for a
 * headless script, whose "language" is a tile ("Web") and not a name to say.
 */
export function languageName(entryPath: string): string | null {
  const id = langForPath(entryPath)
  if (!id || id === 'web' || id === 'js') return null
  return languages.find((l) => l.id === id)?.label ?? null
}


const JAVA_MAIN = /public\s+static\s+void\s+main\s*\(/
/** A JUnit test class: Run on it runs its tests (runtimes/java bootstrap/Launcher). Any Jupiter test kind counts, not only @Test. */
const JAVA_TEST = /@(?:Test|ParameterizedTest|RepeatedTest|TestFactory)\b/
const JAVA_JUNIT = /\borg\.junit\b/
const CSHARP_MAIN = /\bstatic\s+(?:async\s+)?(?:void|int|Task(?:<\s*int\s*>)?)\s+Main\s*\(/
const C_MAIN = /\b(?:int|void)\s+main\s*\(/

/**
 * Entry-point candidates, best first — Java: file with a main method, then JUnit test classes; Python:
 * main.py/__main__.py else a top-level .py; C#: Main method or Program.cs else a
 * lone .cs; Web: index.html then other .html, else a lone .js/.css.
 */
export function entryCandidates(files: SourceFile[]): string[] {
  const javaMain = files
    .filter((f) => f.path.endsWith('.java') && JAVA_MAIN.test(f.content))
    .map((f) => f.path)
    .sort(byDepthThenName)
  // Test classes after every main: a project's default Run stays its program,
  // and a test file runs its tests when it is the one open.
  const javaTests = files
    .filter((f) => f.path.endsWith('.java') && !JAVA_MAIN.test(f.content) && JAVA_TEST.test(f.content) && JAVA_JUNIT.test(f.content))
    .map((f) => f.path)
    .sort(byDepthThenName)
  const java = [...javaMain, ...javaTests]

  const py = files.filter((f) => f.path.endsWith('.py')).map((f) => f.path)
  const pyNamed = py.filter((p) => baseName(p) === 'main.py' || baseName(p) === '__main__.py').sort(byDepthThenName)
  const pyRoot = py.filter((p) => !p.includes('/')).sort(byDepthThenName)
  const pyOrdered = dedupe([...pyNamed, ...pyRoot])

  const cs = files.filter((f) => f.path.endsWith('.cs')).map((f) => f.path)
  // A Main method, or Program.cs (.NET's top-level-statements convention) —
  // Roslyn resolves the real entry, so a lone .cs is offered regardless of name.
  const csMain = files
    .filter(
      (f) =>
        f.path.endsWith('.cs') &&
        (CSHARP_MAIN.test(f.content) || baseName(f.path).toLowerCase() === 'program.cs'),
    )
    .map((f) => f.path)
    .sort(byDepthThenName)
  const csOrdered = csMain.length ? csMain : cs.length === 1 ? cs : []

  // The .c file declaring main; all .c files compile together, so a lone .c is
  // offered regardless of name. Headers never are.
  const c = files.filter((f) => f.path.endsWith('.c')).map((f) => f.path)
  const cMain = files
    .filter((f) => f.path.endsWith('.c') && C_MAIN.test(f.content))
    .map((f) => f.path)
    .sort(byDepthThenName)
  const cOrdered = cMain.length ? cMain : c.length === 1 ? c : []

  const browser = browserCandidates(files)

  // Whichever stack actually has a runnable entry leads the list.
  return dedupe([...java, ...pyOrdered, ...csOrdered, ...cOrdered, ...browser])
}

/** Browser-runnable candidates: html preferred, else a script or stylesheet. Which engine each selects is `runtimeFor`'s job, not this one's. */
function browserCandidates(files: SourceFile[]): string[] {
  const html = files.filter((f) => /\.html?$/i.test(f.path)).map((f) => f.path)
  if (html.length) {
    const index = html.filter((p) => baseName(p).toLowerCase() === 'index.html').sort(byDepthThenName)
    const rest = html.filter((p) => baseName(p).toLowerCase() !== 'index.html').sort(byDepthThenName)
    return dedupe([...index, ...rest])
  }
  // No HTML: scripts lead CSS (a script is a program, a stylesheet just a demo
  // page); main/index is preferred so a multi-file project runs its real entry.
  const scripts = files.filter((f) => SCRIPT_RE.test(f.path)).map((f) => f.path)
  const named = scripts.filter((p) => /^(main|index)\.[^/]+$/i.test(baseName(p))).sort(byDepthThenName)
  const rest = scripts.filter((p) => !/^(main|index)\.[^/]+$/i.test(baseName(p))).sort(byDepthThenName)
  const css = files.filter((f) => /\.css$/i.test(f.path)).map((f) => f.path).sort(byDepthThenName)
  return dedupe([...named, ...rest, ...css])
}

function baseName(p: string) {
  const i = p.lastIndexOf('/')
  return i === -1 ? p : p.slice(i + 1)
}

function byDepthThenName(a: string, b: string) {
  const da = a.split('/').length
  const db = b.split('/').length
  return da !== db ? da - db : a.localeCompare(b)
}

function dedupe(xs: string[]) {
  return [...new Set(xs)]
}

// Dev/QA seam: lets tools/qa/debug-*.mjs drive an engine (incl. the debugger)
// headlessly without clicking through the UI. Absent from production builds.
if (import.meta.env.DEV && typeof window !== 'undefined') {
  ;(window as unknown as { __warshaRuntime?: unknown }).__warshaRuntime = { runtimeFor, langForPath, kernelFor }
}
