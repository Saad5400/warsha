/**
 * "Format file" (top-right ⋯ menu, Shift+Alt+F) — reformat the active file,
 * client-side, in whichever language it is written in.
 *
 * Java goes through prettier + prettier-plugin-java, loaded on first use only
 * (see `loadJavaFormatter` below) — it never touches CheerpJ. Python goes
 * through black, run inside the *already-booted* Pyodide worker (see
 * `runtimes/python/src/pythonRuntime.ts#format`); this module never boots a
 * second interpreter just to format a file.
 *
 * Deliberately pure: this file does not know about toasts, menus or the
 * editor. `App.tsx` calls `formatFile`, catches what it throws, and decides
 * what the student sees.
 */
import { kernelFor, langForPath, runtimeFor } from '../runtime'
import { maskMagicsForFormat } from '../notebook/magics'
import { detectIndent } from '../editor/indentDisplay'
import { editorLangForPath } from '../editor/setup'
import { formatJson } from '../editor/jsonCheck'

/** Thrown when a .py file is formatted before the student has ever run one —
 *  Pyodide is not booted, and booting it just to format would be a silent,
 *  confusing 11 MB download behind a menu click. */
export class PythonNotLoadedError extends Error {}

/** Every booted Python engine is busy (a program, a notebook cell): formatting would have to wait. */
export class PythonBusyError extends Error {}

/** True for any language `langForPath` recognises, not just Java/Python (the
 *  two `formatFile` handles) — other extensions pass here then throw there. */
export function canFormat(path: string | null): boolean {
  // Plain JSON only: JSON with Comments would lose its comments to a re-print.
  return path !== null && (langForPath(path) !== null || editorLangForPath(path) === 'json')
}

let javaFormatterPromise: Promise<{
  format: (source: string, options: Record<string, unknown>) => Promise<string>
  javaPlugin: unknown
}> | null = null

/** Loaded once per page, on the first Java format — never in the initial
 *  bundle, and never merely because a .java file was opened. */
function loadJavaFormatter() {
  if (!javaFormatterPromise) {
    javaFormatterPromise = Promise.all([import('prettier/standalone'), import('prettier-plugin-java')]).then(
      ([prettier, javaPluginModule]) => ({
        format: prettier.format,
        javaPlugin: javaPluginModule.default,
      }),
    )
  }
  return javaFormatterPromise
}

/** Exported for `actions/generate.ts`, which builds a new source string (fields
 *  spliced into the class) and leans on this same pass (at the file's own indent unit) to lay it out
 *  canonically — the generator writes rough Java, prettier makes it idiomatic. */
export async function formatJava(source: string): Promise<string> {
  const { format, javaPlugin } = await loadJavaFormatter()
  // Keep the file's own indentation (VS Code formats with the detected
  // tabSize/insertSpaces): a 2-space file must not come back 4-space. A file
  // with nothing indented yet detects as the 4-space default.
  const indent = detectIndent(source)
  return format(source, {
    parser: 'java',
    plugins: [javaPlugin],
    tabWidth: indent.tabs ? 4 : indent.unit,
    useTabs: indent.tabs,
  })
}

async function formatPython(path: string, source: string): Promise<string> {
  // Either Python engine can format — the program runner or the notebook kernel, whichever
  // is already booted (a student working only in a notebook never booted the runner).
  // …and one that is free: a worker running a program or a cell would refuse (and Format on
  // Save must never sit waiting behind a long cell).
  const engines = [runtimeFor(path), kernelFor('.ipynb')].filter((e) => !!e?.format)
  if (!engines.length) throw new Error('Python formatting is unavailable.')
  const ready = engines.filter((e) => !e!.isReady || e!.isReady())
  if (!ready.length) throw new PythonNotLoadedError('Python has not been loaded yet.')
  const free = ready.find((e) => !e!.isBusy?.())
  if (!free) throw new PythonBusyError('Python is busy running code.')
  return free.format!(source)
}

/**
 * Reformat one notebook cell: its IPython lines are masked from black and put
 * back, and the trailing newline black adds is dropped (a cell does not end in one).
 * A cell whose body is data (`%%writefile`, `%%html`) comes back unchanged.
 */
export async function formatCell(source: string): Promise<string> {
  const mask = maskMagicsForFormat(source)
  if (!mask) return source
  const formatted = await formatPython('cell.py', mask.masked)
  return mask.restore(formatted).replace(/\n+$/, '')
}

/**
 * Reformats `source`. Rejects with `PythonNotLoadedError` for the one case
 * the caller should word differently; any other extension is a caller bug,
 * not user-facing, and rejects like any other error.
 */
export async function formatFile(path: string, source: string): Promise<string> {
  const lang = langForPath(path)
  if (lang === 'java') return formatJava(source)
  if (lang === 'python') return formatPython(path, source)
  if (editorLangForPath(path) === 'json') {
    // VS Code's JSON formatter keeps the file's indent; a flat one-liner gets two spaces.
    const ind = detectIndent(source)
    return formatJson(source, ind.tabs ? '\t' : /\n[ \t]/.test(source) ? ind.unit : 2)
  }
  throw new Error(`Cannot format ${path}: unrecognised language.`)
}
