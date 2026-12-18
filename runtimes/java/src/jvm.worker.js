/* Warsha Java runtime -- the CheerpJ JVM, hosted in a Web Worker.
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

/* Engine assets worth measuring, for a determinate progress bar.
 *
 * Streaming them ourselves reports real byte counts and leaves them in the HTTP
 * cache for cheerpjInit, which then does NOT download them again: they are
 * served with `cache-control: max-age=31536000`, and a repeat fetch measured
 * 2 ms against 208 ms for the first one.
 *
 * The byte SIZES have to be hardcoded. The CDN sends
 * `access-control-allow-origin: *` and even lists content-length in
 * `access-control-expose-headers`, but it never actually SENDS a Content-Length
 * (responses are gzip/chunked; verified with `Accept-Encoding: identity` too), so
 * `response.headers.get('content-length')` is null and there is no way to learn
 * the total from the response itself. These are the measured sizes of the
 * PINNED 4.3 assets; if they are ever wrong the code below falls back to
 * reporting `loaded` with no total, which degrades the UI to an indeterminate
 * sweep rather than showing a bar that lies. */
const MEASURED_ASSETS = [
  { name: 'cj3.wasm', bytes: 372758 },
  { name: 'cj3.js', bytes: 666055 },
  // Per-runtime native module: each Java version has its own cj3n<version>.wasm
  // and the loader fetches whichever `version` selects. It is the single
  // biggest asset, so leaving it out made the bar finish at ~24% and stall.
  { name: `cj3n${JAVA_VERSION}.wasm`, bytes: 3227431 },
]

/* The byte ranges of CheerpJ's Java 17 runtime that a boot plus a first compile
 * and run of a Scanner/collections program read, for cheerpjInit's
 * `preloadResources`. Without it CheerpJ fetches them lazily, one ranged chunk
 * at a time, each waiting on the last: on a first visit that was ~8.4 MB of the
 * module image trickling in behind the boot and then again behind the first
 * compile. With it they are requested at once, in parallel, at init. Once they
 * are in the HTTP cache, a preload costs nothing.
 *
 * Generated, not written: boot Warsha in a fresh profile, run a program,
 * let the warm-up finish, then evaluate `cjGetRuntimeResources()` in this
 * worker (tools/qa/measure-java-latency.mjs's PRELOAD=dump prints it). Tied to
 * the pinned CheerpJ 4.3 and JAVA_VERSION 17: regenerate it when either moves
 * -- a stale list only costs wasted bytes, never correctness. */
const PRELOAD_RESOURCES = {
  '/lt/17/lib/modules': [0, 131072, 1179648, 6291456, 6422528, 7208960, 7864320, 8519680, 9175040, 9306112, 9437184, 10092544, 19005440, 19136512, 19660800, 19922944, 37617664, 37748736, 37879808, 38273024],
  '/lt/etc/users': [0, 131072],
  '/lt/etc/localtime': [],
  '/lt/17/jre/lib/cheerpj-handlers.jar': [0, 131072],
  '/lt/17/jre/lib/cheerpj-awt.jar': [0, 131072],
  '/lt/17/jre/lib/cheerpj-jsobject.jar': [0, 131072],
  '/lt/17/conf/security/java.security': [0, 131072],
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
    post(payload)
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
      boot(message.cdnBase || CDN_BASE).catch((error) => {
        post({ type: 'fatal', duringBoot: true, text: describe(error) })
      })
      return

    case 'prebuild':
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
      // Someone needs a warm compiler now (the video driver): skip the delay.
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

/**
 * Reports the bytes CheerpJ downloads during a phase -- the boot, or the first
 * compile -- as download progress.
 *
 * The measured prefetch above is only the ~4 MB engine core. Booting then
 * pulls the Java 17 runtime itself, and the first compile pulls every platform
 * class ECJ touches -- tens of MB of module image, fetched lazily in ranged
 * chunks -- while the worker said nothing but "Starting the Java engine…" or
 * "Compiling your code…" with a seconds counter. On a slow school or phone
 * connection that silence outlasted the shell's stall watchdog, which failed a
 * download that was progressing fine. Each chunk now counts, so a moving byte
 * total is both what the student sees and what keeps the watchdog fed.
 *
 * cheerpOS.js calls the global fetch per chunk, so wrapping it is enough. The
 * count reads a clone, never the body CheerpJ consumes (a rebuilt Response
 * would lose `url`, which CheerpJ reads). Silent unless `gate` announced: a
 * warm start must not flash a bar. Returns the function that unwraps fetch.
 *
 * Every chunk reports, so the shell's stall watchdog (app/src/runtime/
 * stallWatchdog.ts) restarts its window for as long as bytes arrive. While they
 * do, `downloadReport` is what is posted (the boot says `download`: 45 s from
 * the last chunk, so a dead link is still caught fast); a second without one
 * goes back to `phaseReport` (boot or compile: CPU work, minutes of budget).
 */
function reportDownloads(gate, phaseReport, expectedBytes, downloadReport = phaseReport) {
  const original = self.fetch
  let loaded = 0
  let lastReport = 0
  let quiet = 0
  let stopped = false
  const settle = () => {
    clearTimeout(quiet)
    // No chunk for a second: what follows is the phase's own work, not a download.
    quiet = setTimeout(() => {
      if (!stopped && gate.announced) post(phaseReport)
    }, QUIET_MS)
  }
  self.fetch = async (...args) => {
    const response = await original(...args)
    if (response.body && !stopped) {
      const reader = response.clone().body.getReader()
      ;(async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read()
            // A chunk still streaming in after the phase ended belongs to the next one.
            if (done || stopped) return
            loaded += value.byteLength
            const now = performance.now()
            if (gate.announced && now - lastReport > 250) {
              lastReport = now
              // A floor, never a promise: past it the bar just keeps up with `loaded`.
              post({ ...downloadReport, loaded, total: Math.max(expectedBytes, loaded) })
            }
            settle()
          }
        } catch {
          // The real reader's error is CheerpJ's to report.
        }
      })()
    }
    return response
  }
  return () => {
    stopped = true
    clearTimeout(quiet)
    self.fetch = original
  }
}

/** How long without a downloaded chunk before a phase's progress says what it is doing again. */
const QUIET_MS = 1000

/* What a cold boot and a cold first compile download, measured for the PINNED
 * CheerpJ 4.3 / Java 17 runtime (fresh profile, a Scanner program): ~10.1 MB and
 * ~5.6 MB. Used as the floor of `total` so the status bar can show a percent, the
 * same way the C and C# workers floor theirs; a bigger download just runs past it. */
const BOOT_DOWNLOAD_BYTES = 10_500_000
const FIRST_COMPILE_DOWNLOAD_BYTES = 6_000_000

async function boot(cdnBase) {
  const started = performance.now()

  await Promise.all([prefetchEngine(cdnBase), repairFilesDb()])

  // Gated like the download: cheerpjInit came back in 34-93ms on a warm cache
  // and starting the prebuilt Server is similarly quick, so a bar that appears
  // and vanishes inside 100ms would read as a glitch.
  // (importScripts blocks this thread, so the timer can only fire once the
  // loader is in and we are inside cheerpjInit.)
  const bootReport = { type: 'progress', phase: 'boot', message: 'Starting the Java engine…' }
  const bootGate = announceAfter(bootReport)

  // Classic script, on purpose and non-negotiably -- see the file header.
  importScripts(cdnBase + 'loader.js')
  // The boot is a download as far as the student can tell ("Downloading Java").
  const stopCounting = reportDownloads(bootGate, bootReport, BOOT_DOWNLOAD_BYTES, { type: 'progress', phase: 'download', message: 'Downloading Java (one-time)…' })

  await cheerpjInit({
    status: 'none',
    version: JAVA_VERSION,
    preloadResources: PRELOAD_RESOURCES,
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
  if (warmedUp || compilerWarm || warmUpTimer !== null) return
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

  const settled = cheerpjRunMain('warsha.Server', bootJarPath + ':' + compilerJarPath, junitJarPath, junitRunnerJarPath).then(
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
 * Streams the two large engine assets to report real byte progress, then leaves
 * them in the HTTP cache for cheerpjInit. Best effort: any failure here is
 * downgraded to an indeterminate message and cheerpjInit fetches them itself.
 */
async function prefetchEngine(cdnBase) {
  const label = 'Downloading Java engine (one-time)…'
  const gate = announceAfter({ type: 'progress', phase: 'download', message: label })
  try {
    const responses = await Promise.all(
      MEASURED_ASSETS.map((asset) => fetch(cdnBase + asset.name, { cache: 'force-cache' })),
    )
    if (responses.some((response) => !response.ok)) throw new Error('engine prefetch failed')

    // Content-Length is not exposed cross-origin (see MEASURED_ASSETS), so the
    // total comes from the pinned sizes. Dropped the moment reality disagrees,
    // so the UI degrades to an indeterminate sweep rather than a bar that lies.
    let total = MEASURED_ASSETS.reduce((sum, asset) => sum + asset.bytes, 0)

    let loaded = 0
    let lastReport = 0
    const report = (force) => {
      // Silent on a cache hit: if the download never got slow enough to be
      // announced, it must not emit byte counts either.
      if (!gate.announced) return
      const now = performance.now()
      if (!force && now - lastReport < 120) return
      lastReport = now
      post({ type: 'progress', phase: 'download', message: label, loaded, total })
    }

    await Promise.all(
      responses.map(async (response) => {
        // No body reader (very old browsers): just drain it.
        if (!response.body) {
          await response.arrayBuffer()
          return
        }
        const reader = response.body.getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          loaded += value.byteLength
          if (total !== undefined && loaded > total) total = undefined
          report(false)
        }
      }),
    )
    report(true)
  } catch {
    if (gate.announced) post({ type: 'progress', phase: 'download', message: label })
  } finally {
    gate.cancel()
  }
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

async function compileAndRun({ runId, files, entryPath, debug }) {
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
  const stopCounting = reportDownloads(compileGate, compileReport, FIRST_COMPILE_DOWNLOAD_BYTES)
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
  //    the clock starts here. A settled Server main during this wait means the
  //    student's own code called System.exit() and took the shared JVM down
  //    with it -- CheerpJ hands us the exit code as the main's result. This
  //    worker cannot be trusted for another run, so say so and let the main
  //    thread respawn it.
  const runWait = waitPhase('run')
  const runStarted = performance.now()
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
      const stopCounting = reportDownloads(gate, report, FIRST_COMPILE_DOWNLOAD_BYTES)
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
  // Both spellings exist in 4.3 and are interchangeable; the docs use the first.
  const add = self.cheerpOSAddStringFile || self.cheerpjAddStringFile
  add(path, new TextEncoder().encode(content))
}

function describe(error) {
  if (!error) return 'unknown worker error'
  return String((error && error.stack) || error)
}
