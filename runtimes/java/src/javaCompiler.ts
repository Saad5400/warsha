import type { ProgressReport, SourceFile } from './types'

/** Class files for the JVM worker's `run` message: see bootstrap/Program.java. */
export interface CompiledProgram {
  classes: Uint8Array
  mainClass: string
  junit: boolean
  ms: number
}

export interface CompileResult {
  /** null when the project has errors; `diagnostics` then says which. */
  program: CompiledProgram | null
  diagnostics: string
  ms: number
}

type FromWorker =
  | { type: 'compiled-outside'; id: number; diagnostics: string; program: CompiledProgram | null; ms: number }
  | { type: 'compiler-failed'; id: number; text: string }
  | { type: 'progress'; phase: 'compile'; message: string; loaded?: number; total?: number }
  | { type: 'internal'; level: string; text: string; noise: boolean }

export interface JavaCompilerOptions {
  /** jvm.worker.js, whose second role this is. */
  workerUrl: string
  /** Same rules as JavaRuntimeOptions.compilerJarPath. */
  paths: { compiler: string; more: string; boot: string; junit: string }
  onProgress(report: ProgressReport): void
  onInternalLog(entry: { level: string; text: string; noise: boolean }): void
}

/** A minimal module that declares a WebAssembly GC struct. */
const GC_MODULE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 95, 1, 120, 0])

/**
 * The Java compiler outside the JVM: ECJ as WebAssembly in a worker of its own
 * (the end of jvm.worker.js). It is the same ECJ with the same options as the one
 * inside CheerpJ and gives the same result, but its first compile takes a
 * fraction of a second instead of over ten.
 *
 * It never has the last word on whether a project can be compiled: when it cannot
 * be used, `compile` answers null and the caller falls back to the JVM's own.
 */
export class JavaCompiler {
  private worker: Worker | null = null
  private nextId = 0
  private readonly waiting = new Map<number, (result: CompileResult | null) => void>()
  /** The newest compile, by what it compiled: a prebuild's result is the Run's. */
  private latest: { key: string; result: Promise<CompileResult | null> } | null = null
  /** It failed before it ever compiled anything: trying again would only cost time. */
  private broken = false
  private worked = false
  /** What it last said while busy, for a run that starts listening late; null when idle. */
  progress: ProgressReport | null = null

  constructor(private readonly options: JavaCompilerOptions) {}

  /** Needs WebAssembly GC: Chrome 119, Firefox 120, Safari 18.2. */
  static supported(): boolean {
    try {
      return typeof DecompressionStream === 'function' && WebAssembly.validate(GC_MODULE)
    } catch {
      return false
    }
  }

  get usable(): boolean {
    return !this.broken
  }

  /** Has compiled something, so the next compile is fast. */
  get isWarm(): boolean {
    return this.worked
  }

  /** Starts downloading and loading it. Idempotent. */
  start(): void {
    if (this.worker || this.broken) return
    const worker = new Worker(this.options.workerUrl)
    this.worker = worker
    worker.onmessage = (event: MessageEvent<FromWorker>) => {
      if (this.worker === worker) this.onMessage(event.data)
    }
    worker.onerror = (event) => {
      event.preventDefault()
      if (this.worker === worker) this.fail(event.message || 'worker error')
    }
    worker.postMessage({ type: 'init-compiler', paths: this.options.paths })
  }

  /** Null: this compiler cannot say; ask the JVM's. */
  compile(files: SourceFile[], entryPath: string): Promise<CompileResult | null> {
    const sources = files.filter((file) => file.path.endsWith('.java'))
    // A project that is a module of its own needs ECJ's module path handling.
    if (this.broken || sources.some((file) => /(^|\/)module-info\.java$/.test(file.path))) return Promise.resolve(null)
    const key = JSON.stringify([entryPath, sources.map((file) => [file.path, file.content])])
    if (this.latest?.key === key) return this.latest.result
    this.start()
    const id = ++this.nextId
    const result = new Promise<CompileResult | null>((resolve) => {
      this.waiting.set(id, resolve)
      this.worker?.postMessage({ type: 'compile', id, files: sources, entryPath })
    })
    this.latest = { key, result }
    return result
  }

  /** Drops the worker and whatever it is doing; the next compile starts another. */
  stop(): void {
    this.worker?.terminate()
    this.worker = null
    this.latest = null
    this.progress = null
    for (const resolve of [...this.waiting.values()]) resolve(null)
    this.waiting.clear()
  }

  private fail(text: string): void {
    this.options.onInternalLog({ level: 'error', text: `java compiler failed: ${text}`, noise: false })
    if (!this.worked) this.broken = true
    this.stop()
  }

  private onMessage(message: FromWorker): void {
    switch (message.type) {
      case 'compiled-outside':
        this.worked = true
        this.waiting.get(message.id)?.({ program: message.program, diagnostics: message.diagnostics, ms: message.ms })
        this.waiting.delete(message.id)
        if (this.waiting.size === 0) this.progress = null
        return
      case 'compiler-failed':
        // What it left behind in there is anyone's guess: start over.
        this.fail(message.text)
        return
      case 'progress':
        this.progress = { phase: message.phase, message: message.message, loaded: message.loaded, total: message.total }
        this.options.onProgress(this.progress)
        return
      case 'internal':
        this.options.onInternalLog({ level: message.level, text: message.text, noise: message.noise })
        return
    }
  }
}
