# C runtime (clang-wasm) — integration notes

Peer of `runtimes/java`, `runtimes/python`, `runtimes/csharp`. Implements the app's
`Runtime` contract (`app/src/runtime/types.ts`) and is registered under the id `c` in
`app/src/runtime/index.ts`. It runs student **C** entirely on the device — no server.

See `M0-FINDINGS.md` for the spike that chose the toolchain and settled the stdin
architecture, and `PLAN.md` for the original design.

## What it is

- **Compiler:** the [`clang/clang`](https://wasmer.io/wasmer/clang) Wasmer package
  (clang 16 + wasm-ld + a WASI sysroot), driven through
  [`@wasmer/sdk`](https://github.com/wasmerio/wasmer-js).
- **Executor:** we run the compiled module **ourselves** under
  [`@bjorn3/browser_wasi_shim`](https://github.com/bjorn3/browser_wasi_shim), *not*
  through the SDK's runner (see "Why self-host" below).

One `ClangRuntime` instance owns one **module worker** (`src/clang.worker.js`). The
worker downloads the toolchain once, warms the WASI sysroot, and is reused across runs.

## Two-phase run

1. **Compile.** All project `.c` files (plus a tiny synthetic `__warsha_rt.c`, below)
   are written into a Wasmer `Directory`, mounted at `/project`, and compiled with
   `clang -O1 -Wl,--export-memory ... -lm -o /project/out.wasm`. clang diagnostics
   stream to **stderr**; a non-zero exit ends the run with **exit code 1** and nothing
   executes — the same contract as ECJ (Java) and Roslyn (C#). Headers (`.h`) ride along
   in the mount so `#include "…"` resolves; they are never entry points.
2. **Run.** The worker instantiates `out.wasm` and runs it to completion **on the worker
   thread**. A normal `return N` / `exit(N)` surfaces as **exit code N**.

`entryCandidates` offers the `.c` that declares `main`; all `.c` compile and link
together into one program (one `main` per project, like the other engines).

## Why self-host execution (the WASIX story)

The `clang/clang` package emits **WASIX**, not plain `wasm32-wasi`: the output imports
`wasi_snapshot_preview1.*` **plus** `wasix_32v1.{futex_wait,futex_wake,futex_wake_all,
callback_signal}` and a **shared** `env.memory`. Two consequences:

- The SDK's own runner is the only thing that natively runs WASIX — **but its live
  stdin never delivers to a blocked `scanf`** (only batch `run({stdin})` works, which
  rules out interactive prompt/response). Confirmed in the M0 spike.
- So we run the module ourselves under a WASI shim, which lets us own the stdin fd. To
  make WASIX output run under the (preview1) shim we: parse the imported memory's limits
  from the binary and supply our own `new WebAssembly.Memory({…, shared:true})` as
  `env.memory`; **stub** the `wasix_32v1.*` funcs as `() => 0` (a single-threaded student
  program never contends a futex); and wire our own `Fd`s for stdin/stdout/stderr. The
  preview1 syscalls the shim implements are ABI-compatible with what the output imports.

## stdin — interactive, over a SharedArrayBuffer

Same protocol as the Python/C# workers (`STATE_EMPTY/LINE/EOF`, `Atomics.wait/notify`),
so it needs **cross-origin isolation** (`crossOriginIsolated === true`; coi-serviceworker
provides it). The difference: C reads a **byte stream** (scanf/getchar/fread), not lines,
so the delivered bytes keep their trailing `\n`, and the stdin `Fd.fd_read` returns bytes
from the current line until drained, then parks for the next.

**stdout is unbuffered.** wasi-libc is musl-based and does not flush a line-buffered
stdout when stdin is read (a glibc-ism), so a `printf("Enter: ")` prompt with no `\n`/
`fflush` would never show before the program blocks. A synthetic `__warsha_rt.c`
constructor calls `setvbuf(stdout/stderr, _IONBF)` so every write reaches the host
immediately; the host then **coalesces** those writes (flush on threshold, before a stdin
read, and at exit) so bulk output stays fast. Student source is untouched.

## Lifecycle

`kill()` = `worker.terminate()` (kills the thread even mid-`Atomics.wait` or mid-CPU-loop
— a `while(1){}` runs on the worker thread) + a **silent respawn**, so the next `run()`
only pays the re-warm. `dispose()` terminates without respawning (page going away).

## Staging & assets

`npm run assets` copies `src/clang.worker.js` verbatim to
`app/public/warsha-clang.worker.js` (peer of `warsha-jvm.worker.js`); the runtime loads it
by URL. The worker currently imports `@wasmer/sdk` and `browser_wasi_shim` from **unpkg**
(CDN), which works under the app's COEP-credentialless isolation. Versions are pinned in
the worker's import URLs.

## Debugging (line-by-line)

`run(files, entry, io, { debug })` implements the debug protocol in
`app/src/runtime/debug.ts`; `canDebug(path)` is true for `.c`. There is no in-browser
wasm debugger, so a debug run compiles an **instrumented copy** of the sources (plain
runs are untouched: no parser load, `-O1`, no hooks):

- `src/instrument.js` parses every `.c`/`.h` with tree-sitter (`tree-sitter-c` grammar
  on `web-tree-sitter`, both loaded by the worker on the first debug run only) and
  inserts, **always on the same line**, `__wd_line(file, line)` before each statement
  and inside loop conditions, a cleanup-guarded shadow-frame `__wd_enter` per function,
  `__wd_reg(name, &var, typeDescriptor, dims…)` after each declaration (cleanup-guarded
  so leaving the block unregisters), and a per-TU constructor registering globals and
  every visible struct's layout (`offsetof`/`sizeof`). The hooks are `warsha.*` wasm
  imports declared in a prelude force-included with `-include`, so no line moves.
- Build: a plain `-fsyntax-only` pass first (the student-facing diagnostics, with the
  student's own columns), then the instrumented build at `-O0 -w`. If only the
  struct-layout constructor fails it retries without layouts; if the instrumentation
  still won't compile, the program runs **plainly** with a one-line console note.
- The worker's `DebugEngine` serves the imports: breakpoints/steps/pause are decided in
  `line`; a stop posts `dbg-stop` and **parks inside the import on `Atomics.wait`** over
  a second SharedArrayBuffer, through which the main thread sends resume, pause,
  breakpoint sets and `variables(ref)` requests (the worker's event loop is blocked for
  the whole run). Values are decoded straight from wasm memory by type descriptor.
- A trap (divide by zero, out-of-bounds, abort) becomes an `exception` stop with the
  shadow call stack intact; resuming then ends the run as before.

Known limits: one stop per line (several statements on a line, or a one-line loop, are
one step); statements inside `#if`/`#ifdef` blocks *within* a function body, and lines
the parser can't read cleanly (typically a statement-like macro such as
`FOREACH(x) {`, plus the statement after it), get no hooks; `for`-loop variables
declared over several lines aren't shown; in functions that use `goto` (or case labels
inside nested blocks) an inner-block variable can linger in Locals after its block
ends; `long double` shows as `<long double>`; function pointers aren't expandable; no
`evaluate` (the shell resolves `a.b[2]` paths itself); warnings aren't repeated in a
debug run's instrumented build (the syntax pass shows them).

## Known follow-ups

- **Where the toolchain comes from.** `@wasmer/sdk` and the WASI shim are jsDelivr npm
  URLs. The `clang/clang` `.webc` is ours: gzipped (111 MB → 34 MB) in 4 MiB parts on the
  repository's `engines` branch, served by jsDelivr, pinned by commit and SHA-256
  (`TOOLCHAIN` in `src/clang.worker.js`), with the Wasmer registry as the fallback. Parts
  that small are kept by the browser from the first visit; the 111 MB original was not,
  so it was downloaded twice.
- **QA.** A `verify-c.mjs` (peer of `verify-csharp.mjs`) driving the built app: Run →
  output, interactive `scanf`, compile error → stderr + exit 1, Stop → respawn.
- **C++ is deferred**, gated on a precompiled-header path — see `M0-FINDINGS.md`.
