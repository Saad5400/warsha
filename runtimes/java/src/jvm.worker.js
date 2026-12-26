/* Warsha Java runtime -- the CheerpJ JVM, hosted in a Web Worker.
 *
 * javaRuntime.ts starts this file TWICE. One worker is the JVM ('init'). The
 * other is the compiler ('init-compiler', at the end of the file): ECJ made into
 * WebAssembly, which hands the JVM finished class files. Loading ECJ inside
 * CheerpJ instead takes over ten seconds, so that is only the spare. They are
 * two workers so that they start in parallel and Stop does not cost a compiler;
 * one file because they share the download code.
 *
 * ============================ READ THIS FIRST ============================
 * This file MUST be loaded as a CLASSIC worker: `new Worker(url)` with NO
 * `{ type: 'module' }`, and CheerpJ's loader MUST arrive via importScripts.
 *
 * loader.js declares cheerpjInit inside an `if (!self.cj3LoaderPath) { ... }`
 * block. That only reaches global scope under sloppy-mode classic-script
 * hoisting rules; in a module worker it stays block-scoped and `cheerpjInit` is
 * simply not defined. The failure is silent and confusing, so it is worth being
 * explicit: this is the OPPOSITE of runtimes/python, whose worker must be a
 * module. Under Vite that difference matters -- `worker.format` is a single
 * global setting -- see INTEGRATION.md.
 *
 * Why a worker at all: cheerpjInit() can only be called once per JS context
 * ("CheerpJ: Already initialized") and CheerpJ 4.3 exposes no terminate,
 * interrupt or exit call. A Java `while (true) {}` performs no I/O and so never
 * yields, which hard-freezes whichever event loop the JVM runs on -- verified,
 * the tab becomes unrecoverable. worker.terminate() is the only real kill.
 *
 * ======================= THE RESIDENT SERVER DESIGN ======================
 * Each cheerpjRunMain call gets a FRESH classloader (measured: a static set in
 * one call reads false in the next), so the old one-main-per-phase design
 * reloaded ECJ on every compile and re-paid its multi-second warm-up on every
 * single Run. Instead, ONE long-lived main -- warsha.Server -- is started after
 * boot and stays parked on the async Bridge.nextCommand native; every run is a
 * command into that loop, so ECJ loads once per session and stays JIT-warm.
 *
 * The Warsha bootstrap classes arrive PREBUILT in warsha-boot.jar (built by
 * build-bootstrap.sh, deployed at the site root beside ecj.jar). They used to
 * be compiled in the browser on first visit and cached in IndexedDB behind a
 * source hash. That is gone: on Java 17 ECJ can only see the platform classes
 * after warsha.Platform.prepare() has run inside the same JVM invocation, and
 * the fresh-classloader rule above means there is no invocation in which our
 * code could have prepared anything before ECJ's own main ran. Shipping the
 * classes also removes 5-15s from a first visit and deletes the entire stamp
 * cache along with it.
 * =========================================================================
 */

const CDN_BASE = 'https://cjrtnc.leaningtech.com/4.3/'

/* CheerpJ's Java runtime. 8, 11 and 17 are offered; 17 is the newest, and the
 * only one Warsha has ever shipped other than 8. Changing this is NOT a flag
 * flip -- the compiler cannot see the platform classes on 9+ without
 * warsha.Platform, and warsha-boot.jar's bytecode target has to match. */
const JAVA_VERSION = 17

/* Prebuilt Warsha bootstrap. A jar, not a directory: /app/ is the web server
 * over HTTP, which has no directory listing, so a directory classpath entry
 * resolves nothing. See build-bootstrap.sh. */
const DEFAULT_BOOT_JAR_PATH = '/app/warsha-boot.jar'

/* The student program's working directory, set per run from its id -- MUST
 * match Workspace.rootFor in bootstrap/Workspace.java, plus the trailing slash. */
let workdir = '/files/warsha-work/'
const workdirFor = (runId) => {
  const scope = /^([0-9a-z]+)_/.exec(runId)
  return scope ? `/files/warsha-work-${scope[1]}/` : '/files/warsha-work/'
}

/* CheerpJ's own files, fetched together before its loader asks for them one
 * after another, and left in the HTTP cache (and the service worker's) for it:
 * they are served with `cache-control: max-age=31536000`.
 *
 * The byte SIZES have to be hardcoded. These responses are gzip/chunked, so
 * Content-Length is absent and the progress bar cannot learn a total from them.
 * Measured (decoded) for the PINNED 4.3 assets; a wrong one only skews the bar. */
const ENGINE_ASSETS = [
  { name: 'loader.js', bytes: 7521 },
  { name: 'cheerpOS.js', bytes: 90871 },
  { name: 'cj3.wasm', bytes: 372758 },
  { name: 'cj3.js', bytes: 666055 },
  // Per-runtime native module: each Java version has its own cj3n<version>.wasm
  // and the loader fetches whichever `version` selects.
  { name: `cj3n${JAVA_VERSION}.wasm`, bytes: 3227431 },
]

/* The byte ranges [start, end) of CheerpJ's Java 17 runtime that a boot plus the
 * run of a small program read, read-ahead included (a first compile in here reads
 * 2 MB more, on demand: that is the spare's cost). They are
 * fetched up front, in parallel (see "engine downloads" below), instead of when
 * the JVM trips over them one at a time.
 *
 * Measured, not written: the ranged requests of a fresh profile's first Run
 * (tools/qa/java-download-check.mjs prints any this list misses). Tied to the
 * pinned CheerpJ 4.3 and JAVA_VERSION 17: re-measure when either moves -- a
 * stale list only costs wasted bytes, never correctness. */
const PREFETCH_RANGES = {
  [`${JAVA_VERSION}/lib/modules`]: [
    [0, 7208960], [7733248, 8257536], [9699328, 10223616],
    [19005440, 19267584], [37617664, 38145733],
  ],
  [`${JAVA_VERSION}/conf/security/java.security`]: [[0, 131072]],
  [`${JAVA_VERSION}/jre/lib/cheerpj-jsobject.jar`]: [[0, 131072]],
  [`${JAVA_VERSION}/jre/lib/cheerpj-awt.jar`]: [[0, 131072]],
  [`${JAVA_VERSION}/jre/lib/cheerpj-handlers.jar`]: [[0, 131072]],
  'etc/users': [[0, 131072]],
  // Answers 204, so it is never kept as a piece: asked for early, for the HTTP cache.
  'etc/localtime': [[0, 131072]],
}

/* Noise CheerpJ emits on the JS console, which must never reach a student.
 * ECJ's parser has one enormous generated method (Parser.consumeRule) that
 * CheerpJ's JIT refuses, so it logs a "JIT failure - please report a bug" line
 * and falls back to the interpreter on EVERY compile. Harmless, alarming, and
 * it would otherwise sit directly above the program's first line of output.
 *
 * Nothing from the console is forwarded to the student's console in this
 * runtime -- program output arrives through the Bridge natives and compiler
 * diagnostics through Bridge.writeDiag -- so console text goes to the
 * 'internal' channel only, for the harness and for debugging. That makes the
 * filter structural rather than a regex someone can accidentally delete, but
 * the regex is kept so genuine noise is also labelled as such. */
const RUNTIME_NOISE = /^JIT failure|please report a bug/

const post = (msg) => self.postMessage(msg)

/* A warm start must be SILENT: the shell treats a visible progress block on
 * run #2 as evidence that caching is broken (app/ARCHITECTURE.md §2). Cached
 * assets resolve in tens of milliseconds, cheerpjInit itself came back in
 * 34-93ms warm, and a prebuilt bootstrap makes starting the Server the only
 * other boot work -- so announcing a phase the instant it starts would flash a
 * bar on screen for work that was already done.
 *
 * Every phase announcement is therefore delayed and cancelled if the phase
 * finishes first. Byte-level updates are also gated on the announcement having
 * fired, so a cache hit emits no progress at all rather than a single 100%
 * report. */
const ANNOUNCE_AFTER_MS = 250

function announceAfter(payload) {
  let fired = false
  const timer = setTimeout(() => {
    fired = true
    post(typeof payload === 'function' ? payload() : payload)
  }, ANNOUNCE_AFTER_MS)
  return {
    get announced() {
      return fired
    },
    cancel() {
      clearTimeout(timer)
    },
  }
}

for (const level of ['log', 'info', 'warn', 'error']) {
  const original = console[level].bind(console)
  console[level] = (...args) => {
    original(...args)
    const text = args.map(String).join(' ')
    post({ type: 'internal', level, text, noise: RUNTIME_NOISE.test(text) })
  }
}

// --- state -----------------------------------------------------------------

let compilerJarPath = '/app/ecj.jar'
let bootJarPath = DEFAULT_BOOT_JAR_PATH
/* JUnit and Warsha's runner for it (both built by fetch-compiler.sh /
 * build-bootstrap.sh). Handed to the Server as arguments; only a project that
 * imports org.junit ever reads them (bootstrap/Build.java, Launcher.java). */
let junitJarPath = '/app/junit.jar'
let junitRunnerJarPath = '/app/warsha-junit.jar'
let initStarted = false

/** False while the page has a compiler of its own: then the ECJ in this JVM is not
 * downloaded or warmed until something has to be compiled here after all. */
let compilesHere = true

/** Resolves the pending Bridge.readLine(). */
let stdinWaiter = null
/** Lines submitted before Java asked for them. `null` entries mean EOF. */
const stdinQueue = []

/** Resolves the Server loop's pending Bridge.nextCommand(). */
let commandWaiter = null
/** Commands submitted before the Server asked for one. */
const commandQueue = []

/** phase name -> FIFO of resolvers waiting on Bridge.phaseDone for it. */
const phaseWaiters = Object.create(null)

/** Settles (with the JVM's exit code) when the Server main returns or dies. */
let serverExited = null
/** True from the Server reporting phase "server" 0 until its main settles. */
let serverLive = false

/**
 * Serializes everything sent into the Server's single-threaded loop: the
 * boot-time warm-up compile and every run. A Run pressed while the warm-up is
 * still compiling simply queues behind it -- never two commands in flight.
 */
let commandChain = Promise.resolve()

function enqueueCommandWork(work) {
  const next = commandChain.then(work, work)
  // Keep the chain alive whatever `work` did; each job reports its own errors.
  commandChain = next.catch(() => {})
  return next
}

// --- natives ---------------------------------------------------------------
// Naming is Java_<fully.qualified.Class with underscores>_<method>. The first
// argument is a CheerpJ library handle. CheerpJ AWAITS async natives, which is
// what genuinely parks the Java thread on a read -- no SharedArrayBuffer and no
// Atomics.wait, so no COOP/COEP headers are required of the host.

async function Java_warsha_Bridge_readLine() {
  if (stdinQueue.length) return stdinQueue.shift()
  post({ type: 'stdin-request' })
  return await new Promise((resolve) => {
    stdinWaiter = resolve
  })
}

async function Java_warsha_Bridge_writeOut(lib, text) {
  post({ type: 'stdout', text })
}

async function Java_warsha_Bridge_writeErr(lib, text) {
  post({ type: 'stderr', text })
}

async function Java_warsha_Bridge_writeDiag(lib, text) {
  // A compile ahead of the Run (prebuild) reports nothing: the student did not
  // ask for it, and a Run queued behind it must not show its stale errors.
  if (silentDiagnostics) return
  post({ type: 'diag', text })
}

async function Java_warsha_Bridge_phaseDone(lib, phase, code) {
  // Not a phase anyone awaits: Build saying ECJ has now run in this JVM.
  if (String(phase) === 'ecj') {
    markCompilerWarm()
    return
  }
  const waiters = phaseWaiters[String(phase)]
  if (waiters && waiters.length) waiters.shift()(Number(code))
  // No waiter means nobody asked (e.g. a report after the run was abandoned);
  // dropping it is correct -- each phase is awaited before the next command.
}

async function Java_warsha_Bridge_nextCommand() {
  if (commandQueue.length) return commandQueue.shift()
  return await new Promise((resolve) => {
    commandWaiter = resolve
  })
}

/* What the student's program did to its working directory (bootstrap/Workspace),
 * reported by the Server after the program returns and before phaseDone("run"),
 * so collecting them here and posting them just ahead of 'done' keeps the
 * runtime's ordering promise: files first, then the exit. */
let fileChanges = { written: [], deleted: [], skipped: [] }

async function Java_warsha_Bridge_fileWritten(lib, path, content) {
  fileChanges.written.push({ path: String(path), content: String(content) })
}

async function Java_warsha_Bridge_fileDeleted(lib, path) {
  fileChanges.deleted.push(String(path))
}

async function Java_warsha_Bridge_fileSkipped(lib, path) {
  fileChanges.skipped.push(String(path))
}

function flushFileChanges() {
  const change = fileChanges
  fileChanges = { written: [], deleted: [], skipped: [] }
  if (change.written.length || change.deleted.length || change.skipped.length) {
    post({ type: 'files', ...change })
  }
}

// --- debugger (bootstrap/Dbg.java) -------------------------------------------
// A debug run parks the program inside debugStop exactly like a Scanner read
// parks it inside readLine: the native returns a promise that the page's next
// debugger command resolves. Control that arrives while the program RUNS
// (pause, breakpoint edits) waits in `debugControl` until Dbg polls for it.

/** null on a plain run; otherwise what Dbg has not collected yet. */
let debugControl = null
/** Resolves the parked program's pending debugStop/debugReply. */
let debugWaiter = null
const debugQueue = []

function debugNextCommand() {
  if (debugQueue.length) return debugQueue.shift()
  return new Promise((resolve) => {
    debugWaiter = resolve
  })
}

async function Java_warsha_Bridge_debugStop(lib, json) {
  post({ type: 'debug-stop', json: String(json) })
  return await debugNextCommand()
}

async function Java_warsha_Bridge_debugReply(lib, json) {
  post({ type: 'debug-vars', json: String(json) })
  return await debugNextCommand()
}

/** "pause\tentry\tbreakpoints" (breakpoints "-" = unchanged), or null when nothing is pending. */
async function Java_warsha_Bridge_debugPoll() {
  const c = debugControl
  if (!c || (!c.pause && !c.entry && c.bps === null)) return null
  const control = `${c.pause ? 1 : 0}\t${c.entry ? 1 : 0}\t${c.bps === null ? '-' : c.bps}`
  c.pause = false
  c.entry = false
  c.bps = null
  return control
}

/** A test class's result as JSON (warsha.junit.Runner), before the run's 'done'. */
async function Java_warsha_Bridge_testReport(lib, json) {
  post({ type: 'tests', json: String(json) })
}

async function Java_warsha_Bridge_writeInternal(lib, text) {
  post({ type: 'internal', level: 'log', text: String(text), noise: false })
}

/** One-shot promise for the next phaseDone report of `phase`. */
function waitPhase(phase) {
  return new Promise((resolve) => {
    if (!phaseWaiters[phase]) phaseWaiters[phase] = []
    phaseWaiters[phase].push(resolve)
  })
}

function sendCommand(command) {
  if (commandWaiter) {
    const waiter = commandWaiter
    commandWaiter = null
    waiter(command)
  } else {
    commandQueue.push(command)
  }
}

// --- messages from the main thread ------------------------------------------

self.onmessage = (event) => {
  const message = event.data
  // Only the runtime posts here, always an object; anything else is not ours.
  if (!message || typeof message !== 'object') return
  switch (message.type) {
    case 'init':
      if (initStarted) return
      initStarted = true
      compilerJarPath = message.compilerJarPath || compilerJarPath
      bootJarPath = message.bootJarPath || bootJarPath
      junitJarPath = message.junitJarPath || junitJarPath
      junitRunnerJarPath = message.junitRunnerJarPath || junitRunnerJarPath
      compilesHere = !message.compiledElsewhere
      boot(message.cdnBase || CDN_BASE).catch((error) => {
        post({ type: 'fatal', duringBoot: true, text: describe(error) })
      })
      return

    case 'init-compiler':
      if (initStarted) return
      initStarted = true
      startCompiler(message)
      return

    case 'compile':
      compileOutside(message)
      return

    case 'prebuild':
      compilesHere = true
      // Only the newest matters: a queued one is replaced, not added to.
      pendingPrebuild = message
      if (!prebuildQueued) {
        prebuildQueued = true
        enqueueCommandWork(() => {
          prebuildQueued = false
          const next = pendingPrebuild
          pendingPrebuild = null
          return next ? prebuild(next) : undefined
        })
      }
      return

    case 'warm-now':
      // Someone needs a warm compiler now (the video driver, or a page that lost
      // its own): skip the delay.
      compilesHere = true
      if (compilerWarm) post({ type: 'warm' })
      else {
        cancelPendingWarmUp()
        if (!warmedUp) {
          warmedUp = true
          enqueueCommandWork(() => warmCompiler())
        }
      }
      return

    case 'run':
      // A compile ahead of this run that has not started is moot: the run
      // compiles (or reuses) for itself. One already in the JVM cannot be
      // stopped, so it reports progress for the run waiting on it instead.
      pendingPrebuild = null
      if (!message.program) compilesHere = true
      if (background) background.promote()
      // A run outranks the warm-up. If the warm-up has not been sent to the
      // Server yet, drop it: commands are serialised inside the JVM, so a
      // warm-up already in flight would make this run wait out the whole ~12s
      // ECJ load -- which is exactly what a student sees when they refresh and
      // press Run. Their own project may not even need ECJ (Build reuses the
      // previous session's compiled output when nothing changed), and finding
      // that out takes milliseconds.
      cancelPendingWarmUp()
      enqueueCommandWork(() =>
        compileAndRun(message)
          .catch((error) => {
            post({ type: 'fatal', text: describe(error) })
          })
          // Whatever the run needed, the NEXT compile still wants a warm ECJ.
          .finally(() => scheduleWarmUp(0)),
      )
      return

    case 'debug-cmd': {
      const waiter = debugWaiter
      if (waiter) {
        debugWaiter = null
        waiter(message.cmd)
      } else {
        debugQueue.push(message.cmd)
      }
      return
    }

    case 'debug-bps':
      if (debugControl) debugControl.bps = message.bps
      return

    case 'debug-pause':
      if (debugControl) debugControl.pause = true
      return

    case 'stdin': {
      // message.line === null is EOF.
      const waiter = stdinWaiter
      if (waiter) {
        stdinWaiter = null
        waiter(message.line)
      } else {
        stdinQueue.push(message.line)
      }
      return
    }
  }
}

// --- working directory -----------------------------------------------------

/**
 * Makes a relative file name resolve inside the program's working directory.
 *
 * CheerpJ has no cwd: cheerpOS.js's cheerpjNormalizePath pins every relative
 * path to /files/ ("TODO: Support cwd" in its source). Workspace points
 * user.dir, java.io's cached copy of it and NIO's default directory at the
 * workspace, but plain java.io hands a relative name straight to the platform
 * -- so `new Scanner(new File("data.txt"))`, `new FileReader("data.txt")` and
 * `new FileWriter("out.txt")`, the file I/O every Java course teaches, read
 * from and wrote to /files/ instead: the project's data.txt was "not found",
 * and out.txt never reached the explorer (it piled up in IndexedDB instead).
 *
 * cheerpOS.js is a classic script imported into this worker's global scope and
 * calls the function by its global name, so replacing the global is enough.
 * Only relative paths change; everything Warsha and CheerpJ themselves open is
 * absolute (/app/, /lt/, /files/warsha-run-*, /str/). Workspace's
 * `relative=ok|MISSES` probe on the internal channel is the check that this
 * still takes after a CheerpJ upgrade.
 */
function anchorRelativePaths() {
  const normalize = self.cheerpjNormalizePath
  if (typeof normalize !== 'function') {
    post({ type: 'internal', level: 'warn', text: 'warsha-workdir: cheerpjNormalizePath not found; relative java.io paths resolve to /files/', noise: false })
    return
  }
  self.cheerpjNormalizePath = (path) =>
    normalize(typeof path === 'string' && path !== '' && !path.startsWith('/') ? workdir + path : path)
}

// --- boot ------------------------------------------------------------------

// --- engine downloads --------------------------------------------------------
// CheerpJ reads its Java runtime (a 38 MB module image on its CDN) and our jars
// in 128 KB HTTP ranges, mostly one waiting on the last. Left alone that made
// Java slow in two ways, both measured on the live site (2026-12-25):
//   - every range is a round trip. The first compile read ecj.jar in ~20 of
//     them, in sequence: on a phone, minutes of waiting for 3.4 MB.
//   - browsers did not keep the module image's ranges, whatever its max-age
//     says: EVERY visit downloaded the same ~10 MB again.
// So the worker's fetch answers ranged reads itself:
//   - our jars are fetched whole, once, and every range is cut from that copy.
//     A plain GET also lets the service worker keep them, and needs no Range
//     support from the host. They come from a CDN when it has them (MIRRORED).
//   - the runtime's ranges are kept as pieces in Cache Storage: in the
//     student's own browser, still downloaded from CheerpJ's CDN, which its
//     licence requires (docs/legal/THIRD-PARTY.md). What a first Run needs is
//     fetched ahead in parallel, and each piece is kept the moment it lands, so
//     an interrupted download resumes instead of starting over.
// Storage is best effort throughout: without it everything still works, from
// memory, for the life of this worker.

const nativeFetch = self.fetch.bind(self)

/** Bytes downloaded so far, bytes known to be needed, and requests in flight. */
const downloads = { loaded: 0, total: 0, pending: 0, onBytes: null }

const DOWNLOAD_ATTEMPTS = 5
/** For what Java cannot start without: keep asking, so a dropped connection resumes by
 * itself. Giving up would leave CheerpJ hung on a missing piece, silently; while this
 * waits, no bytes arrive and the shell's watchdog shows the network failure card. */
const UNTIL_IT_ARRIVES = Infinity
const RETRY_MAX_MS = 8000
/** A request silent this long is dropped and retried; under the shell's 45 s watchdog. */
const DOWNLOAD_STALL_MS = 20_000

/**
 * One GET, counted, retried on a network error, a stall or a 5xx. Resolves with
 * the body as a Blob when `accept(response)`, otherwise with the unread response.
 */
async function download(url, init, accept, attempts = DOWNLOAD_ATTEMPTS) {
  downloads.pending++
  try {
    for (let attempt = 1; ; attempt++) {
      const abort = new AbortController()
      let got = 0
      let timer = 0
      const watch = () => {
        clearTimeout(timer)
        const due = performance.now() + DOWNLOAD_STALL_MS
        timer = setTimeout(() => {
          // Fired late: this thread was busy running Java, not the network silent.
          if (performance.now() - due > 1000) watch()
          else abort.abort()
        }, DOWNLOAD_STALL_MS)
      }
      try {
        watch()
        const response = await nativeFetch(url, { ...init, signal: abort.signal })
        if (response.status >= 500) throw new Error(`${url} answered ${response.status}`)
        if (!accept(response)) return { response, blob: null }
        const parts = []
        const reader = response.body.getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          watch()
          parts.push(value)
          got += value.byteLength
          downloads.loaded += value.byteLength
          downloads.onBytes?.()
        }
        return { response, blob: new Blob(parts) }
      } catch (error) {
        downloads.loaded -= got
        const offline = navigator.onLine === false
        if (attempt >= attempts || (offline && attempts !== UNTIL_IT_ARRIVES)) throw error
        await new Promise((resolve) => {
          setTimeout(resolve, Math.min(RETRY_MAX_MS, 500 * 2 ** (attempt - 1)))
          if (offline) self.addEventListener('online', resolve, { once: true })
        })
      } finally {
        clearTimeout(timer)
      }
    }
  } finally {
    downloads.pending--
  }
}

/** "bytes=a-b" -> [a, b] inclusive (b may be Infinity); null for anything else. */
function parseRange(header) {
  const m = /^bytes=(\d+)-(\d*)$/.exec(header || '')
  return m ? [Number(m[1]), m[2] === '' ? Infinity : Number(m[2])] : null
}

/** The 206 a server would send for `body`, which holds bytes start..end of `total`. */
function partialResponse(url, body, start, end, total, modified) {
  const headers = { 'content-range': `bytes ${start}-${end}/${total}`, 'content-length': String(end - start + 1) }
  if (modified) headers['last-modified'] = modified
  const response = new Response(body, { status: 206, headers })
  // CheerpJ reads `url`, which a constructed Response leaves empty.
  Object.defineProperty(response, 'url', { value: url })
  return response
}

/* Our jars and compiler on jsDelivr, which has servers near students; ours is in Germany. The
 * same bytes, from the repository's `engines` branch: pinned by commit, checked by
 * hash, and only ever a shortcut -- whatever goes wrong there, our own copy is
 * fetched. Bump together with fetch-compiler.sh, which fails the build otherwise.
 * Leave the commit of a file that did not change: a new address is a new download. */
const MIRROR_BASE = 'https://cdn.jsdelivr.net/gh/Saad5400/warsha@'
const MIRRORED = {
  '/ecj.jar': {
    name: '19edc3d524a08478d1755741295188ed10ad2f56/java/ecj-3.46.0.bin', bytes: 3370586,
    sha256: 'd0d43f8e2d7003e5efed612e2cbb5f01870043397d8f1bbe536fd9128f4fcbf7',
  },
  '/java-compiler.bin': {
    name: '0fd2bde1aa825232d8cf832b8521c7bd89e425f7/java/java-compiler-1.bin', bytes: 2156252,
    sha256: '3466a6121032efa5777559f01ef295c64ece00a2f37352248b94201f3522f64c',
  },
  '/java-compiler-more.bin': {
    name: '0fd2bde1aa825232d8cf832b8521c7bd89e425f7/java/java-compiler-more-1.bin', bytes: 939467,
    sha256: 'e40276073d93bb945219c77b726cdfc59fdbe871b1ad0c0bd618281336b313c6',
  },
  '/junit.jar': {
    name: '19edc3d524a08478d1755741295188ed10ad2f56/java/junit-platform-console-standalone-1.11.4.bin', bytes: 2809597,
    sha256: 'b016ef6b1c3454d6d7c2c88ce081dabf289699686af6622d6e4e2e1b54b4a2fc',
  },
}

/** The mirror's copy of one of our files, or null when there is none or it cannot be trusted. */
async function mirroredFile(url) {
  const { origin, hostname, pathname } = new URL(url)
  const copy = MIRRORED[pathname]
  // `localhost` is the native apps: their jars are already on the device.
  if (!copy || origin !== self.location.origin || hostname === 'localhost') return null
  downloads.total += copy.bytes
  try {
    const { blob } = await download(MIRROR_BASE + copy.name, {}, (response) => response.ok, 1)
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))
    if (Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('') === copy.sha256) return { blob, modified: null }
  } catch {
    // Unreachable, blocked or refused: our own copy is next.
  }
  downloads.total -= copy.bytes
  return null
}

/** url -> null, or the promise of `{ blob, modified }`; null inside when unusable. */
const wholeFiles = new Map()

async function ownFile(url, attempts) {
  const { response, blob } = await download(url, {}, (response) => {
    const usable = response.status === 200 && !/text\/html/i.test(response.headers.get('content-type') || '')
    if (usable) downloads.total += Number(response.headers.get('content-length')) || 0
    return usable
  }, attempts)
  return blob && { blob, modified: response.headers.get('last-modified') }
}

function wholeFile(url, attempts) {
  let file = wholeFiles.get(url)
  if (!file) {
    file = mirroredFile(url).then((copy) => copy || ownFile(url, attempts))
    wholeFiles.set(url, file)
    // A failed download is not remembered: the next read asks again.
    file.catch(() => wholeFiles.set(url, null))
  }
  return file
}

async function readWholeFile(url, [start, wantedEnd], init) {
  const file = await wholeFile(url)
  // Missing, or not a file: let CheerpJ see the server's own answer.
  if (!file) return nativeFetch(url, init)
  const total = file.blob.size
  if (start >= total) return new Response(null, { status: 416 })
  const end = Math.min(wantedEnd, total - 1)
  return partialResponse(url, file.blob.slice(start, end + 1), start, end, total, file.modified)
}

/* NOT named warsha-*: the service worker deletes every cache of that name it
 * does not own (coi-serviceworker.js, prune). Bump the number to drop them all. */
const RANGE_CACHE = 'cheerpj-ranges-1'
/** Small enough to land (and be kept) often on a slow link, big enough not to be all round trips. */
const PIECE_BYTES = 512 * 1024
const PREFETCH_PARALLEL = 6
/** The CDN's own max-age. The service worker keeps CheerpJ's loader just as long. */
const PIECE_MAX_AGE_MS = 31_536_000_000

/** url -> { total, modified, pieces: [{ start, end, read(): Promise<Blob | null> }] } */
const rangeFiles = new Map()
let rangeCache = null

function rangeFile(url) {
  let file = rangeFiles.get(url)
  if (!file) rangeFiles.set(url, (file = { url, total: null, modified: '', pieces: [] }))
  return file
}

const dropPiece = (file, piece) => {
  file.pieces = file.pieces.filter((p) => p !== piece)
}

/** Lists the pieces earlier visits kept. Everything needed is in the key, so no body is opened. */
async function openRangeCache() {
  try {
    const cache = await caches.open(RANGE_CACHE)
    for (const name of await caches.keys()) {
      if (name.startsWith('cheerpj-ranges-') && name !== RANGE_CACHE) await caches.delete(name)
    }
    for (const request of await cache.keys()) {
      const key = new URL(request.url)
      const q = key.searchParams
      const [start, end, total, at] = ['start', 'end', 'total', 'at'].map((name) => Number(q.get(name)))
      const modified = q.get('modified') || ''
      key.search = ''
      const file = rangeFile(key.href)
      const sameFile = file.total === null || (file.total === total && file.modified === modified)
      if (!sameFile || Date.now() - at > PIECE_MAX_AGE_MS) {
        cache.delete(request).catch(() => {})
        continue
      }
      file.total = total
      file.modified = modified
      const piece = { start, end }
      let blob = null
      piece.read = () =>
        (blob ??= cache
          .match(request)
          .then((response) => response?.blob())
          .then((body) => (body?.size === end - start + 1 ? body : null))
          .catch(() => null))
      file.pieces.push(piece)
    }
    rangeCache = cache
  } catch {
    // No Cache Storage (private mode, some webviews): memory only.
  }
}

/** Downloads bytes start..end as one piece. `read()` gives null when the server had no such bytes. */
function fetchPiece(file, start, end) {
  const piece = { start, end, response: null }
  const body = (async () => {
    const isRuntime = file.url.endsWith('/modules')
    // no-store for the big file: ranges of one URL queue behind each other in the
    // HTTP cache, which does not keep them anyway.
    const { response, blob } = await download(
      file.url,
      { mode: 'cors', cache: isRuntime ? 'no-store' : 'default', headers: { Range: `bytes=${start}-${end}` } },
      (r) => r.status === 206,
      isRuntime ? UNTIL_IT_ARRIVES : DOWNLOAD_ATTEMPTS,
    )
    const total = blob && Number(/\/(\d+)$/.exec(response.headers.get('content-range') || '')?.[1])
    if (!total || blob.size !== Math.min(end, total - 1) - start + 1) {
      // A directory, a missing file: CheerpJ knows what to make of the answer.
      piece.response = response
      dropPiece(file, piece)
      return null
    }
    const modified = response.headers.get('last-modified') || ''
    if (file.total !== null && (file.total !== total || file.modified !== modified)) {
      // Patched in place on the CDN: nothing kept from before may be mixed with it.
      file.pieces = [piece]
      for (const request of (await rangeCache?.keys()) ?? []) {
        if (request.url.startsWith(file.url + '?')) await rangeCache.delete(request)
      }
    }
    file.total = total
    file.modified = modified
    piece.end = start + blob.size - 1
    const key = new URLSearchParams({ start, end: piece.end, total, modified, at: Date.now() })
    rangeCache?.put(`${file.url}?${key}`, new Response(blob)).catch(() => {})
    return blob
  })()
  body.catch(() => dropPiece(file, piece))
  piece.read = () => body
  file.pieces.push(piece)
  return piece
}

const pieceAt = (file, at) => file.pieces.find((p) => p.start <= at && at <= p.end)

/** The first run of bytes in start..end that no piece holds or is fetching, or null. */
function firstGap(file, start, end) {
  let at = start
  while (at <= end) {
    const piece = pieceAt(file, at)
    if (!piece) {
      const next = Math.min(...file.pieces.map((p) => p.start).filter((s) => s > at))
      return [at, Math.min(end, next - 1)]
    }
    at = piece.end + 1
  }
  return null
}

async function readRange(url, [start, wantedEnd], init) {
  await rangesReady
  const file = rangeFile(url)
  if (wantedEnd === Infinity) return nativeFetch(url, init)
  if (file.total === null) {
    // The first answer says how long the file is, or that it is not one.
    const first = pieceAt(file, start) ?? fetchPiece(file, start, wantedEnd)
    if (!(await first.read())) return first.response.clone()
  }
  if (start >= file.total) return new Response(null, { status: 416 })
  const end = Math.min(wantedEnd, file.total - 1)
  for (let gap = firstGap(file, start, end); gap; gap = firstGap(file, start, end)) fetchPiece(file, ...gap)
  const parts = []
  for (let at = start; at <= end; ) {
    const from = at
    const piece = pieceAt(file, from) ?? fetchPiece(file, from, end)
    const to = Math.min(end, piece.end)
    parts.push([piece, from - piece.start, to - piece.start + 1])
    at = to + 1
  }
  const blobs = await Promise.all(parts.map(([piece]) => piece.read()))
  const lost = parts.filter((_, i) => !blobs[i])
  if (lost.length) {
    // A kept piece the browser evicted or truncated: forget it and download it.
    for (const [piece] of lost) dropPiece(file, piece)
    return readRange(url, [start, wantedEnd], init)
  }
  const body = new Blob(parts.map(([, a, b], i) => blobs[i].slice(a, b)))
  return partialResponse(url, body, start, end, file.total, file.modified)
}

/** Resolves once the pieces earlier visits kept are listed. */
let rangesReady = null

/** Downloads what a first Run reads and this browser does not already hold. */
async function prefetchRanges(cdnBase) {
  await rangesReady
  const queue = []
  for (const [name, ranges] of Object.entries(PREFETCH_RANGES)) {
    const file = rangeFile(cdnBase + name)
    for (const [from, to] of ranges) {
      // The short files are not 128 KB long: a kept one is whole, whatever was asked for.
      const last = Math.min(to, file.total ?? Infinity) - 1
      for (let at = from; at <= last; at += PIECE_BYTES) {
        const end = Math.min(at + PIECE_BYTES - 1, last)
        const gap = firstGap(file, at, end)
        if (!gap) continue
        queue.push([file, at, end])
        if (name.endsWith('/modules')) downloads.total += end - gap[0] + 1
      }
    }
  }
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      // Asked again now: the JVM may have needed, and fetched, some of it first.
      const [file, start, end] = job
      const gap = firstGap(file, start, Math.min(end, (file.total ?? Infinity) - 1))
      if (gap) await fetchPiece(file, ...gap).read().catch(() => {})
    }
  }
  await Promise.all(Array.from({ length: PREFETCH_PARALLEL }, worker))
}

/** Where a CheerpJ path is on the web. Only the /app/ mount is ours to read; see INTEGRATION.md on sub-path sites. */
const jarUrl = (path) => new URL(path.replace(/^\/app\//, '/'), self.location.href).href

/** Installs the fetch CheerpJ sees and starts every download a first Run needs. */
function startDownloads(cdnBase) {
  rangesReady = openRangeCache()
  for (const path of [compilerJarPath, bootJarPath, junitJarPath, junitRunnerJarPath]) wholeFiles.set(jarUrl(path), null)

  // cheerpOS.js calls the global fetch for every range, so replacing it is enough.
  // Everything else, a program's own HTTP requests included, passes straight through.
  self.fetch = (input, init) => {
    const range = typeof input === 'string' ? parseRange(init?.headers?.Range) : null
    if (range) {
      const url = new URL(input, self.location.href).href
      if (wholeFiles.has(url)) return readWholeFile(url, range, init)
      if (url.startsWith(cdnBase)) return readRange(url, range, init)
    }
    return nativeFetch(input, init)
  }

  // JUnit's two jars wait until a project uses them. Failures surface when read.
  wholeFile(jarUrl(bootJarPath), UNTIL_IT_ARRIVES).catch(() => {})
  if (compilesHere) wholeFile(jarUrl(compilerJarPath), UNTIL_IT_ARRIVES).catch(() => {})
  prefetchRanges(cdnBase).catch(() => {})
}

/**
 * Fetches CheerpJ's own scripts and wasm into the HTTP cache, counted. Best
 * effort: whatever fails here, the loader fetches for itself.
 */
async function prefetchEngine(cdnBase) {
  await Promise.all(
    ENGINE_ASSETS.map(async (asset) => {
      downloads.total += asset.bytes
      await download(cdnBase + asset.name, { cache: 'force-cache' }, (response) => response.ok, 2).catch(() => {})
    }),
  )
}

/**
 * Reports downloaded bytes as a phase's progress -- the boot, or a compile that
 * is still waiting for the compiler to arrive. Silent unless `gate` announced: a
 * warm start must not flash a bar. Returns the function that stops it.
 *
 * Every chunk reports, so the shell's stall watchdog (app/src/runtime/
 * stallWatchdog.ts) restarts its window for as long as bytes arrive. When the
 * downloads are done, a second later the report goes back to `phaseReport` (boot
 * or compile: CPU work, minutes of budget); while one is pending it does not, so
 * a dead link is still caught within `download`'s 45 s.
 */
function reportDownloads(gate, phaseReport, downloadReport = phaseReport) {
  const before = downloads.loaded
  let lastReport = 0
  let quiet = 0
  const settle = () => {
    clearTimeout(quiet)
    quiet = setTimeout(() => {
      if (downloads.pending) settle()
      else if (gate.announced) post(phaseReport)
    }, QUIET_MS)
  }
  downloads.onBytes = () => {
    settle()
    const now = performance.now()
    if (!gate.announced || now - lastReport < 250) return
    lastReport = now
    const loaded = downloads.loaded - before
    // Never a promise: past what was expected the bar just keeps up with `loaded`.
    post({ ...downloadReport, loaded, total: Math.max(downloads.total - before, loaded) })
  }
  return () => {
    clearTimeout(quiet)
    downloads.onBytes = null
  }
}

/** How long without a downloaded chunk before a phase's progress says what it is doing again. */
const QUIET_MS = 1000

async function boot(cdnBase) {
  const started = performance.now()

  // Gated: a warm boot takes well under a second, so a bar that appears and
  // vanishes would read as a glitch. The boot is a download as far as the
  // student can tell ("Downloading Java") for as long as one is running.
  const bootReport = { type: 'progress', phase: 'boot', message: 'Starting the Java engine…' }
  const downloadReport = { type: 'progress', phase: 'download', message: 'Downloading Java (one-time)…' }
  const bootGate = announceAfter(() =>
    downloads.pending ? { ...downloadReport, loaded: downloads.loaded, total: Math.max(downloads.total, downloads.loaded) } : bootReport,
  )
  const stopCounting = reportDownloads(bootGate, bootReport, downloadReport)

  startDownloads(cdnBase)
  await Promise.all([prefetchEngine(cdnBase), repairFilesDb()])

  // Classic script, on purpose and non-negotiably -- see the file header.
  importScripts(cdnBase + 'loader.js')

  await cheerpjInit({
    status: 'none',
    version: JAVA_VERSION,
    natives: {
      Java_warsha_Bridge_readLine,
      Java_warsha_Bridge_writeOut,
      Java_warsha_Bridge_writeErr,
      Java_warsha_Bridge_writeDiag,
      Java_warsha_Bridge_phaseDone,
      Java_warsha_Bridge_nextCommand,
      Java_warsha_Bridge_writeInternal,
      Java_warsha_Bridge_fileWritten,
      Java_warsha_Bridge_fileDeleted,
      Java_warsha_Bridge_fileSkipped,
      Java_warsha_Bridge_debugStop,
      Java_warsha_Bridge_debugReply,
      Java_warsha_Bridge_debugPoll,
      Java_warsha_Bridge_testReport,
    },
  })
  const initMs = performance.now() - started
  anchorRelativePaths()

  // The bootstrap is prebuilt, so this either works or the deploy is broken.
  const warmStarted = performance.now()
  let outcome
  try {
    outcome = await startServer()
  } finally {
    stopCounting()
    bootGate.cancel()
  }

  if (outcome !== 0) {
    throw new Error(
      `the Warsha Java engine failed to start (code ${outcome}). warsha-boot.jar is ` +
        'missing, truncated, or was built against a different runtime. This is a ' +
        'Warsha bug, not a problem with your program.',
    )
  }
  const warmMs = performance.now() - warmStarted

  post({ type: 'ready', initMs, warmMs })

  // ECJ's first compile of a session pays its warm-up (loading its own classes
  // over the virtual filesystem) whatever it compiles. Pay it now, in the
  // background, on a throwaway source -- not on the student's first Run. The
  // command chain serializes this behind-the-scenes compile with real runs, so
  // a Run pressed immediately just waits for it, which still beats the old
  // design where the SAME wait happened before load() ever resolved.
  scheduleWarmUp(WARM_UP_DELAY_MS)
}

/* How long the warm-up waits before claiming the JVM.
 *
 * Long enough that a student who reloads and hits Run straight away gets in
 * first -- the Server is single-threaded, so whoever is in the JVM owns it
 * until they are done, and the warm-up owns it for ~12s. Short enough that a
 * student who is reading their code has a warm compiler by the time they edit
 * anything. */
const WARM_UP_DELAY_MS = 1200

let warmUpTimer = null
let warmedUp = false

function scheduleWarmUp(delayMs) {
  if (!compilesHere || warmedUp || compilerWarm || warmUpTimer !== null) return
  warmUpTimer = setTimeout(() => {
    warmUpTimer = null
    warmedUp = true
    enqueueCommandWork(() => warmCompiler())
  }, delayMs)
}

function cancelPendingWarmUp() {
  if (warmUpTimer === null) return
  clearTimeout(warmUpTimer)
  warmUpTimer = null
}

/**
 * Starts warsha.Server from the prebuilt bootstrap jar and reports how that
 * went: 0 running, 3 exited without reporting (jar missing or broken --
 * CheerpJ surfaces ClassNotFoundException as a settled main, not a rejection),
 * any other number a reported startup failure.
 */
function startServer() {
  serverLive = false

  // Boot-time only, so no commands are in flight: drop any waiter left over
  // from a previous attempt, or it would steal this attempt's report.
  for (const phase of Object.keys(phaseWaiters)) delete phaseWaiters[phase]

  const settled = cheerpjRunMain('warsha.Server', bootJarPath, junitJarPath, junitRunnerJarPath, compilerJarPath).then(
    (code) => (typeof code === 'number' ? code : 1),
    () => 1,
  )
  serverExited = settled.then((code) => {
    serverLive = false
    return code
  })

  // phaseDone("server", ...) is called by Java strictly before its main can
  // return, and CheerpJ awaits the native -- so when both happen, the phase
  // report wins this race. The exit branch fires only when the report never
  // came: no Server class, or a bootstrap too broken to reach it.
  return Promise.race([
    waitPhase('server'),
    serverExited.then((code) => (code === 0 ? 3 : code)),
  ]).then((code) => {
    if (code === 0) serverLive = true
    return code
  })
}

/**
 * The background ECJ warm-up: one throwaway compile through the same resident
 * Build path a real run takes. Failures are logged and swallowed -- the worst
 * case is that the student's first compile is as slow as it always was.
 *
 * WHAT IT COMPILES MATTERS, and it did not used to. On Java 8 ECJ read the
 * platform out of rt.jar and an empty class was warm-up enough. On Java 17 the
 * platform comes out of the packed module image, and the expensive part is the
 * FIRST touch of each platform type in a session -- measured: an empty class
 * warmed in ~2s and still left a three-file Scanner program taking ~16s, while
 * the same program compiled again in the same session took ~0.3s.
 *
 * So the warm-up references what a teaching project actually references. It
 * makes the warm-up itself slower, which is fine: it runs in the background
 * while the student is reading their code, and it is the only way the first Run
 * of a session is not the slow one.
 */
const WARM_SOURCE = `import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Scanner;

public class WarshaWarm {
    static class Item {
        private final String name;
        private final int count;
        Item(String name, int count) { this.name = name; this.count = count; }
        String name() { return name; }
        @Override public String toString() { return String.format("%s x%d", name, count); }
        @Override public boolean equals(Object o) {
            return o instanceof Item && Objects.equals(name, ((Item) o).name);
        }
        @Override public int hashCode() { return Objects.hash(name); }
    }

    interface Described { String describe(); }

    static class Named implements Described {
        public String describe() { return "named"; }
    }

    public static void main(String[] args) throws Exception {
        Scanner input = new Scanner(System.in);
        List<Item> items = new ArrayList<Item>(Arrays.asList(new Item("a", 1)));
        Map<String, Item> byName = new HashMap<String, Item>();
        for (Item item : items) byName.put(item.name(), item);
        StringBuilder text = new StringBuilder();
        text.append(byName).append(Math.max(1, items.size())).append(new Named().describe());
        double value = Double.parseDouble("1.5") + Integer.parseInt("2");
        System.out.println(text + " " + value + " " + input.hasNextLine());
        try {
            throw new IllegalStateException("warm");
        } catch (RuntimeException e) {
            System.err.println(e.getMessage());
        }
    }
}
`

async function warmCompiler() {
  // A run or a prebuild that got there first already loaded ECJ.
  if (!serverLive || compilerWarm) return
  const runId = 'warm0'
  addStringFile(`/str/w${runId}_0.java`, WARM_SOURCE)
  addStringFile(`/str/warsha-manifest-${runId}.tsv`, `w${runId}_0.java\tWarshaWarm.java`)
  const started = performance.now()
  const warmed = waitPhase('warm')
  sendCommand(`warm\t${runId}\tWarshaWarm.java`)
  const code = await inBackground(() => Promise.race([warmed, serverExited.then(() => 'dead')]))
  post({
    type: 'internal',
    level: 'log',
    text: `warsha-warmup: ${Math.round(performance.now() - started)}ms code=${code}`,
    noise: false,
  })
}

// --- run -------------------------------------------------------------------

/**
 * `program` is what the page's own compiler made of `files` (see compileOutside);
 * without it they are compiled here first.
 */
async function compileAndRun({ runId, files, entryPath, debug, program }) {
  workdir = workdirFor(runId)
  // The Server main died earlier in the session (a student System.exit whose
  // run already reported, or a fatal). The runtime replaces this worker when
  // told; make sure it is told rather than hanging a run forever.
  if (!serverLive) {
    post({ type: 'done', exit: 1, compileMs: 0, runMs: 0, tainted: true })
    return
  }

  // 0. Drop anything stdin-related left over from the previous run.
  //
  // stdinQueue holds lines the student typed ahead of the program asking for
  // them. A program that exits without consuming them (typing two lines at a
  // prompt that only reads one, or a console that sends EOF when a run ends)
  // would otherwise leave them here, and the NEXT run's first read would be
  // answered from this queue instead of waiting for the student -- silently
  // consuming input nobody typed for it, or seeing an immediate EOF and
  // throwing NoSuchElementException. Both look exactly like the failures the
  // stdin design is required to prevent, so the queue is per-run.
  stdinQueue.length = 0
  stdinWaiter = null
  debugQueue.length = 0
  debugWaiter = null
  debugControl = debug ? { pause: false, entry: !!debug.entry, bps: debug.bps || '' } : null
  fileChanges = { written: [], deleted: [], skipped: [] }

  if (program) {
    // Only the data files matter now; the classes go in as one file.
    stageFiles(runId, files.filter((file) => !file.path.endsWith('.java')))
    addFile(`/str/warsha-program-${runId}`, program.classes)
    post({ type: 'compiled' })
    await launched(program.ms, `launch\t${runId}\t${program.mainClass}\t${program.junit ? 1 : 0}`)
    return
  }

  // 1. Every project file into /str/, the only mount JS can write. Build
  //    compiles the .java ones; Workspace mirrors the rest into the program's
  //    working directory.
  //
  // /str/ is a FLAT namespace: "/str/models/Person.java" appears to be accepted
  // but Java cannot open it. So each file gets an opaque unique name and a
  // manifest carries the real relative path; warsha.Build replays that into a
  // real directory tree under /files/. Names are unique per run because there
  // is no way to delete a /str/ entry, and silently compiling a previous run's
  // source would be the worst possible bug.
  stageFiles(runId, files)

  // 2. Compile (or reuse: Build skips ECJ when the staged project is identical
  //    to the last successfully compiled one). The Server reports through
  //    Bridge.phaseDone; its main settling instead means the JVM died under us.
  //    This is the ONLY phase that can take double-digit seconds on a warm
  //    engine: a JVM that has not compiled yet has to load ECJ's classes first,
  //    ~12s of it on CheerpJ 17 (INTEGRATION.md). It used to report nothing at
  //    all, so the console sat on "Output will appear here…" for the whole of
  //    it. Gated by announceAfter like every other phase, so the common case --
  //    a warm compile, or a reuse hit that skips ECJ entirely -- stays silent.
  const compileWait = waitPhase('compile')
  const compileReport = { type: 'progress', phase: 'compile', message: 'Compiling your code…' }
  const compileGate = announceAfter(compileReport)
  // The first compile's downloads stay "Compiling your code", with bytes: in a run,
  // the shell reads a download as packages the program imports, which these are not.
  const stopCounting = reportDownloads(compileGate, compileReport)
  const compileStarted = performance.now()
  sendCommand(`run\t${runId}\t${entryPath}`)
  let compileStatus
  try {
    compileStatus = await Promise.race([compileWait, serverExited.then(() => 'dead')])
  } finally {
    stopCounting()
    compileGate.cancel()
  }
  const compileMs = performance.now() - compileStarted

  if (compileStatus === 'dead') {
    post({ type: 'done', exit: 1, compileMs, runMs: 0, tainted: true })
    return
  }
  if (compileStatus !== 0) {
    post({ type: 'compile-failed', code: compileStatus, compileMs })
    return
  }
  post({ type: 'compiled' })

  // 3. Run. The Server launches immediately after reporting the compile, so
  //    the clock starts here.
  await launched(compileMs)
}

/** Waits for the program and reports how it ended. `command` starts it, unless that was sent before. */
async function launched(compileMs, command) {
  // A settled Server main during this wait means the student's own code called
  // System.exit() and took the shared JVM down with it -- CheerpJ hands us the
  // exit code as the main's result. This worker cannot be trusted for another
  // run, so say so and let the main thread respawn it.
  const runWait = waitPhase('run')
  const runStarted = performance.now()
  if (command) sendCommand(command)
  const runStatus = await Promise.race([
    runWait,
    serverExited.then((code) => ({ died: true, code })),
  ])
  const runMs = performance.now() - runStarted

  // System.exit() reports through the Server's shutdown hook, if CheerpJ ran it.
  flushFileChanges()
  if (typeof runStatus === 'object') {
    post({ type: 'done', exit: runStatus.code, compileMs, runMs, tainted: true })
    return
  }
  post({ type: 'done', exit: runStatus, compileMs, runMs, tainted: false })
}

/** Every project file into /str/ under a unique flat name, plus the manifest Build replays. */
function stageFiles(runId, files) {
  const manifest = []
  for (let i = 0; i < files.length; i++) {
    const flatName = `w${runId}_${i}.java`
    addStringFile('/str/' + flatName, files[i].content)
    manifest.push(`${flatName}\t${files[i].path}`)
  }
  addStringFile(`/str/warsha-manifest-${runId}.tsv`, manifest.join('\n'))
}

// --- compiling ahead of the Run ----------------------------------------------

/** The newest prebuild not yet handed to the JVM, and whether a job will collect it. */
let pendingPrebuild = null
let prebuildQueued = false
/** True while a prebuild compiles: its diagnostics are not the student's business. */
let silentDiagnostics = false

/**
 * Compiles the open project into Build's reuse cache without running it, so the
 * Run that follows is a cache hit: a launch, not a compile. On a JVM whose ECJ
 * is not loaded yet this is the whole ~12 s first-compile bill, paid while the
 * student reads instead of after they press Run -- and unlike the throwaway
 * WARM_SOURCE it warms exactly the platform classes their code touches.
 * Unchanged sources (a reload) are a reuse hit in milliseconds and load nothing.
 */
async function prebuild({ runId, files, entryPath }) {
  if (!serverLive) return
  stageFiles(runId, files)
  const started = performance.now()
  const done = waitPhase('prebuild')
  silentDiagnostics = true
  let code
  try {
    sendCommand(`prebuild\t${runId}\t${entryPath}`)
    code = await inBackground(() => Promise.race([done, serverExited.then(() => 'dead')]))
  } finally {
    silentDiagnostics = false
  }
  post({
    type: 'internal',
    level: 'log',
    text: `warsha-prebuild: ${Math.round(performance.now() - started)}ms code=${code}`,
    noise: false,
  })
  // A reuse hit loaded no compiler; the next edit still wants a warm one.
  scheduleWarmUp(WARM_UP_DELAY_MS)
}

// --- the compiler's warm state ------------------------------------------------

/** ECJ has compiled something in this JVM (Build reported phase "ecj"). */
let compilerWarm = false

function markCompilerWarm() {
  if (compilerWarm) return
  compilerWarm = true
  cancelPendingWarmUp()
  post({ type: 'warm' })
}

/**
 * Work the student did not ask for (the warm-up, a prebuild) occupying the
 * single-threaded JVM. A Run that arrives meanwhile has to wait for it -- the
 * JVM cannot be interrupted -- and used to wait in silence, on a console that
 * said its program was running. promote() makes the wait say what it is: the
 * same gated "Compiling your code…" report, with download bytes, a real compile
 * shows.
 */
let background = null

async function inBackground(wait) {
  let stop = null
  background = {
    promote() {
      if (stop) return
      const report = { type: 'progress', phase: 'compile', message: 'Compiling your code…' }
      const gate = announceAfter(report)
      const stopCounting = reportDownloads(gate, report)
      stop = () => {
        stopCounting()
        gate.cancel()
      }
    },
  }
  try {
    return await wait()
  } finally {
    background = null
    if (stop) stop()
  }
}

// --- /files/ repair --------------------------------------------------------

/**
 * Removes broken entries from CheerpJ's persistent /files/ filesystem before
 * CheerpJ opens it.
 *
 * /files/ is an IndexedDB ("cjFS_/files/", store "files") keyed by path. Each
 * directory record lists its children ("/name"). A worker terminated in the
 * middle of a mkdir -- a reload, Stop, or tab close while the background warm-up
 * created /files/warsha-run-warm0 -- can leave the parent listing a child whose
 * own record was never written. CheerpJ then dies on every later listFiles() of
 * that directory: cheerpOS.js does `res !== null && res.type` and a missing
 * record is `undefined`, so Build's run-directory cleanup threw
 * "Cannot read properties of undefined (reading 'type')" on EVERY Java run in
 * that browser, forever -- the database survives a hard reload. Seen in the
 * field on 2026-11-14 (root listing "/warsha-run-warm0" with no record).
 *
 * The repair only drops listings that point at nothing and records that are not
 * file-system records at all; it never deletes a real file. It runs on every
 * boot (a few ms for the few dozen records Warsha keeps) and never blocks it:
 * any failure here is reported and boot continues.
 */
async function repairFilesDb() {
  const started = performance.now()
  try {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('cjFS_/files/')
      // No database yet (first visit): do not create one -- CheerpJ creates it at
      // its own version with its own schema. Aborting the upgrade leaves nothing.
      req.onupgradeneeded = () => req.transaction.abort()
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
      req.onblocked = () => reject(new Error('blocked'))
    })
    if (!db) return
    try {
      if (!db.objectStoreNames.contains('files')) return
      const fixed = await new Promise((resolve, reject) => {
        const tx = db.transaction('files', 'readwrite')
        const store = tx.objectStore('files')
        const records = new Map()
        const cursor = store.openCursor()
        const changes = []
        cursor.onsuccess = () => {
          const at = cursor.result
          if (at) {
            records.set(at.key, at.value)
            at.continue()
            return
          }
          const valid = (v) => v !== null && typeof v === 'object' && typeof v.type === 'string'
          for (const [key, value] of records) {
            if (!valid(value)) {
              store.delete(key)
              changes.push(`record ${key}`)
            }
          }
          for (const [key, value] of records) {
            if (!valid(value) || value.type !== 'dir' || !Array.isArray(value.contents)) continue
            const base = String(key).replace(/\/$/, '')
            const keep = value.contents.filter((child) => {
              const path = base + (String(child).startsWith('/') ? '' : '/') + child
              return valid(records.get(path))
            })
            if (keep.length !== value.contents.length) {
              for (const child of value.contents) if (!keep.includes(child)) changes.push(`${key || '/'} -> ${child}`)
              store.put({ ...value, contents: keep }, key)
            }
          }
        }
        cursor.onerror = () => reject(cursor.error)
        tx.oncomplete = () => resolve(changes)
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error || new Error('aborted'))
      })
      if (fixed.length) {
        post({
          type: 'repaired',
          text: `repaired /files/ in ${Math.round(performance.now() - started)}ms: ${fixed.slice(0, 10).join(', ')}`,
        })
      }
    } finally {
      db.close()
    }
  } catch (error) {
    post({ type: 'internal', level: 'warn', text: `warsha-repair: skipped (${describe(error)})`, noise: false })
  }
}

// --- helpers ---------------------------------------------------------------

function addStringFile(path, content) {
  addFile(path, new TextEncoder().encode(content))
}

function addFile(path, bytes) {
  // Both spellings exist in 4.3 and are interchangeable; the docs use the first.
  const add = self.cheerpOSAddStringFile || self.cheerpjAddStringFile
  add(path, bytes)
}

function describe(error) {
  if (!error) return 'unknown worker error'
  return String((error && error.stack) || error)
}

// --- the compiler outside the JVM ----------------------------------------------
// From here on: the second worker of this file. ECJ as WebAssembly, built by
// runtimes/java/compiler, compiling into memory.

/** Paths on this site of what startCompiler was given: { compiler, more, boot, junit }. */
let compilerPaths = null
/** Resolves to what WasmMain exports, with the java.base classes in it. */
let ecj = null
/** Resolves once every other platform class is in too; null until a project needs them. */
let wholePlatform = null
/** path -> promise of whether that jar exists and has been added. */
const jarsAdded = new Map()
let compiling = Promise.resolve()

function startCompiler({ paths }) {
  compilerPaths = paths
  ecj = loadCompiler()
  // Not a compile's failure yet: the first one reports it.
  ecj.catch(() => {})
}

/** Offline with the spare compiler kept from an earlier visit: no use waiting for this one. */
async function spareWillDo() {
  if (navigator.onLine !== false) return false
  const kept = await Promise.all([MIRROR_BASE + MIRRORED['/ecj.jar'].name, jarUrl('/app/ecj.jar')].map((url) => caches.match(url)))
  return kept.some(Boolean)
}

async function unpacked(path) {
  const file = await wholeFile(jarUrl(path), (await spareWillDo()) ? 1 : UNTIL_IT_ARRIVES)
  if (!file) throw new Error(`${path} is not deployed`)
  const plain = file.blob.stream().pipeThrough(new DecompressionStream('gzip'))
  return new Int8Array(await new Response(plain).arrayBuffer())
}

/** The format is compiler/bundle.mjs's. */
async function loadCompiler() {
  const bytes = await unpacked(compilerPaths.compiler)
  const view = new DataView(bytes.buffer)
  let at = 0
  const next = () => {
    const end = at + 4 + view.getInt32(at)
    const part = bytes.subarray(at + 4, end)
    at = end
    return part
  }
  const loader = URL.createObjectURL(new Blob([next()], { type: 'text/javascript' }))
  try {
    const { load } = await import(loader)
    const { exports } = await load(next())
    exports.addPlatform(bytes.subarray(at))
    return exports
  } finally {
    URL.revokeObjectURL(loader)
  }
}

function addJar(java, path) {
  let added = jarsAdded.get(path)
  if (!added) {
    added = wholeFile(jarUrl(path), UNTIL_IT_ARRIVES).then(async (file) => {
      if (file) java.addJar(path, new Int8Array(await file.blob.arrayBuffer()))
      return !!file
    })
    jarsAdded.set(path, added)
  }
  return added
}

/** One at a time, in order. Answers 'compiled-outside', or 'compiler-failed' when it cannot say. */
function compileOutside({ id, files, entryPath }) {
  compiling = compiling.then(async () => {
    const report = { type: 'progress', phase: 'compile', message: 'Compiling your code…' }
    const gate = announceAfter(report)
    const stopCounting = reportDownloads(gate, report)
    try {
      const java = await ecj
      const started = performance.now()
      const sources = files.filter((file) => file.path.endsWith('.java'))
      const mentions = (text) => sources.some((file) => file.content.includes(text))
      const classpath = []
      const junit = mentions('org.junit') && (await addJar(java, compilerPaths.junit))
      if (junit) classpath.push(compilerPaths.junit)
      // A debug run's sources call warsha.Dbg.
      if (mentions('warsha.') && (await addJar(java, compilerPaths.boot))) classpath.push(compilerPaths.boot)
      const compile = () => java.compile(sources.map((file) => file.path), sources.map((file) => file.content), classpath)
      if (!compile()) {
        await (wholePlatform ??= unpacked(compilerPaths.more).then((pack) => java.addPlatform(pack)))
        compile()
      }
      const classes = java.succeeded() ? new Uint8Array(java.program().buffer) : null
      const ms = performance.now() - started
      post({
        type: 'compiled-outside',
        id,
        diagnostics: java.diagnostics(),
        program: classes && { classes, mainClass: java.mainClass(entryPath), junit, ms },
        ms,
      })
    } catch (error) {
      post({ type: 'compiler-failed', id, text: describe(error) })
    } finally {
      stopCounting()
      gate.cancel()
    }
  })
}
