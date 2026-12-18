# warsha — run code in the real Warsha, from a shell or an agent

`warsha` runs a project in the real Warsha IDE and returns what a student would see. Java runs
through CheerpJ, Python through Pyodide, and C#, C and Web projects run in the same engines the site
uses. It is built for agents that write lessons: they can try a program, read its exact console
output or JUnit results, and see a picture of the screen, all without rendering a video.

The work happens in a **daemon** that keeps Warsha warm. A cold Java run costs 20–50 s in a fresh
page, mostly booting the JVM. With the daemon, a warm run takes about a second.

```
warsha run  <dir|files…> [--entry X.java] [--stdin <file|->] [--timeout <s>] [--json]
warsha test <dir>        [--timeout <s>] [--verbose] [--json]
warsha shot <dir|files…> [--entry X] [--state <json|file>] [--run] [--stdin <file|->] [--size WxH] [-o out.png] [--json]
warsha status [--json]
warsha stop
warsha serve [--tabs N] [--idle <min>] [--repo <checkout>] [--dist <build>] [--warm java,junit,python] …
warsha mcp
```

## Install

```bash
cd tools/cli && npm ci                        # playwright-core, the MCP SDK, zod
ln -s "$PWD/bin/warsha.mjs" ~/.local/bin/warsha   # optional: `warsha` on PATH
```

The daemon also needs two things:

- **The app's dependencies.** It builds `app/` with the repo's own build, so `app/node_modules` must
  exist. Run `npm ci` in `app/`, or hard-link the folder from another checkout with
  `cp -al ../warsha/app/node_modules app/`.
- **A Chromium.** By default it uses the newest one Playwright installed
  (`~/.cache/ms-playwright/chromium-*`, the same one catodemy-videos' capture uses). If there is none,
  it falls back to `/usr/bin/google-chrome`. Set `CHROME` to use another.

## Commands

```bash
$ echo Saad | warsha run projects/lab4/answers --stdin -
Name: Saad
Hello, Saad!
Finished. (exit code 0)
── Main.java · ok · exit 0 · run 0.07 s · wall 1.21 s (warm java) · tab 1
```

**`run`** imports the folder (or the files) as a new Warsha project, opens the entry file, and presses
Run through the Run button's own path. It prints the console transcript, then one summary line:

- **run** is the run time Warsha shows.
- **wall** is everything this call waited for: the import, the save, and the run.
- **warm** or **cold** tells you whether this tab had that language's engine up already.

If no `--entry` is given, the entry is the file Warsha itself would run: a Java `main`, then a JUnit
test class, then `main.py`, a top-level `.py`, a C# `Main`, a C `main`, `index.html`, and so on.
`--stdin` lines are typed one per prompt.

A program that is still waiting for input after the last line is **stopped**. So is one that runs
past `--timeout` seconds (default 60; the timeout counts the program's own time, not engine start or
compile). Either way you get the transcript so far, and exit status 124. Otherwise the exit status is
the program's own exit code.

**`test`** runs every JUnit 5 test class in the folder: a `.java` file with `@Test` (or
`@ParameterizedTest`, …) and an `org.junit` import, and no `main`. Each class runs the way Warsha runs
a test class when it is the open file. If the folder holds no files of its own but has sub-folders,
each sub-folder is treated as its own project, so two lab answers that both declare
`class Calculator` never meet. It prints a ✔ or ✘ per class and the failed tests with their messages.
The exit status is 0 only if everything passed.

```bash
$ warsha test ../catodemy-videos/projects/java1-laith-lab6/answers/
✔ answers/calculator/CalculatorTest.java: 4 passed, 0 failed, 0 skipped · 309 ms in the JVM · wall 2.94 s (warm)
✔ answers/grade-calculator/GradeCalculatorTest.java: 8 passed, 0 failed, 0 skipped · 379 ms in the JVM · wall 1.99 s (warm)
OK: 2 test classes, 12 passed, 0 failed, 0 skipped
```

JUnit needs a Warsha build that runs JUnit test classes (main since #51).
Without it, `test` reports that no JUnit report came back and points at that branch.

**`shot`** saves a PNG of the IDE with the project open. Without `-o` it goes to a temp file, and the
path is printed. There are three ways to take it:

- **As opened:** just the project, with nothing run (an empty console, as a fresh project shows it).
- **After a real run:** pass `--run` (and `--stdin`). The console shows the real output.
- **In a video state:** pass `--state`. This is a `VideoState` for video mode's `show()`, from
  `app/src/videoMode.ts`. Fields you leave out default to the open file's text, scrolled to the
  top, with no caret and no console. With a state, `--json` also returns the boxes `show()`
  measured: the editor, the console, and the `ranges`/`outTexts` you asked for.

The picture uses the teaching video's geometry: 827×685 CSS px at 1.5×, editor font 26, console font
23, English UI. These are the numbers in catodemy-videos `capture/warsha_capture.mjs`. Use `--size` to
change the viewport for one shot.

```bash
warsha shot projects/lab4/answers --run --stdin input.txt -o /tmp/after-run.png
warsha shot projects/lab4/answers --state '{"caret": 120, "top": 3, "ranges": [{"id": "loop", "from": 80, "to": 140}]}' --json
```

**`status`** shows whether the daemon runs, which build it serves, its tabs and which languages are
warm in each, and the browser's and the box's memory. It never starts the daemon. **`stop`** stops
it.

Add `--json` to any command for machine-readable output (a `run` result is `{entry, lang, status,
exitCode, durationMs, loadMs, wallMs, text, tests, stopped, warm, tab}`).

## MCP server

`warsha mcp`, or `bin/warsha-mcp.mjs`, is an MCP server over stdio. It uses the official TypeScript
SDK (`@modelcontextprotocol/server` v2) and answers both 2025-era and current clients. It has four
tools:

| Tool | Does |
| --- | --- |
| `run_code` | `{path \| files, entry?, stdin?, timeout_s?}`: the transcript, exit code and timing, as `warsha run` prints them |
| `run_tests` | `{path \| files, timeout_s?}`: JUnit results per class, as `warsha test` prints them |
| `screenshot` | `{path \| files, entry?, run?, stdin?, state?, width?, height?}`: the PNG as image content, plus the run and the `show()` boxes |
| `status` | the daemon's state (never starts it) |

`path` is a folder or file path, or a list of them; give absolute paths. You can pass `files:
[{name, content}]` instead. The MCP server is a thin front: it calls the same functions as the CLI
(`src/ops.mjs`), talks to the same daemon, and starts the daemon on first use.

Register it with Claude Code:

```bash
claude mcp add warsha -- node /home/saad/code/warsha/tools/cli/bin/warsha-mcp.mjs
# all projects:            claude mcp add -s user warsha -- node …/warsha-mcp.mjs
# serve another checkout:  claude mcp add warsha -e WARSHA_REPO=/path/to/checkout -- node …/warsha-mcp.mjs
```

## The daemon

- **Started by the first call** that needs it. It runs detached and logs to
  `~/.cache/warsha-cli/daemon.log`. Two first calls at once still start only one daemon. To run it in
  the foreground instead, use `warsha serve`.
- **Serves a local production build.** It runs `npm run build` in `app/` (never the dev server, never
  warsha.sb.sa). Each build is made once per commit and kept in `~/.cache/warsha-cli/builds/<commit>`;
  uncommitted changes to `app/`, `runtimes/` or `docs/design/` get their own key. Only the two newest
  builds are kept, at about 100 MB each. The build is served with production nginx's headers: COOP/COEP,
  byte ranges for CheerpJ's jar reads, and the SPA fallback.
- **Runs one headless Chromium** with a persistent profile (`~/.cache/warsha-cli/profile`), so the CDN
  runtimes stay cached between daemons.
- **Keeps a small pool of tabs** (default 2), all at `?video=1`. Each tab has its own fixed origin,
  `127.0.0.1:47310 + slot`, so tabs never share storage and none of them shows "open in another tab".
  The first tab boots at start and warms the calling language first. The other languages warm while
  the tab is idle, in the order java, junit, python.
- **Opens a second tab only when needed:** a call has to wait, and at least `WARSHA_MIN_FREE_MB`
  (3500) MB is available. Extra tabs close after 10 idle minutes, or at once if available memory
  drops under `WARSHA_CRITICAL_MB` (2000). earlyoom kills processes at 8 % free. The browser uses
  about 1.5 GB with one warm tab and about 2.3 GB with two (measured as RSS).
- **Recovers on its own.** A crashed tab is replaced, and the call that crashed is retried once on a
  new tab. A tab that has imported 300 projects is wiped and reloaded. If the browser itself goes
  away, it is relaunched on the next call.
- **Stop costs a JVM.** When a run is stopped (a timeout, or input it was not given), Warsha replaces
  the engine, as it does for a student. The tab warms Java again once it is idle, which takes about
  25 s; a second tab covers calls meanwhile.
- **Never reports to analytics.** Requests to `analytics.sb.sa` and `warsha-api.sb.sa` are blocked in
  the daemon's browser.
- **Exits** after 30 idle minutes (`WARSHA_IDLE_MINUTES`), on `warsha stop`, or on SIGTERM. The control
  port is random, on 127.0.0.1 only, and needs the per-start token in `daemon.json` (mode 600).

| Variable | Default | |
| --- | --- | --- |
| `WARSHA_REPO` | this checkout | build and serve another Warsha checkout (e.g. a branch under test) |
| `WARSHA_DIST` | — | serve this prebuilt `dist/` as is |
| `WARSHA_TABS` | 2 | most tabs (1–4) |
| `WARSHA_WARM` | `java,junit,python` | languages each tab warms (`csharp`, `c` too) |
| `WARSHA_IDLE_MINUTES` | 30 | 0 = never stop |
| `WARSHA_MIN_FREE_MB` / `WARSHA_CRITICAL_MB` | 3500 / 2000 | memory guard |
| `WARSHA_WIDTH` `WARSHA_HEIGHT` `WARSHA_SCALE` `WARSHA_FONT` | 827 685 1.5 26 | screenshot geometry |
| `WARSHA_PORT_BASE` | 47310 | first tab's port |
| `WARSHA_CLI_HOME` | `~/.cache/warsha-cli` | state directory |
| `CHROME` | newest Playwright Chromium | browser binary |

Settings apply when the daemon starts. A daemon started for a different build keeps serving its own
build until you `warsha stop` it; `warsha status` shows which build it serves.

## Timings

Measured on 2026-12-18 on the shared 16-core, 19 GB box (load average 5–7). The build served
ran JUnit, and the times are end to end, as the shell saw them:

| | |
| --- | --- |
| first call, daemon not running (build cached) | 20 s (25–57 s while the box was loaded; plus about 20–50 s once per commit to build) |
| warm Java run, code changed | 0.9 s (wall 0.7 s) |
| warm Python run | 0.75 s (wall 0.5 s) |
| `warsha test` on lab 6's answers (2 classes, 12 tests) | 2.1 s |
| `warsha shot` / `shot --run` | 0.6 s / 1.2 s |

The second and third calls after a cold start can take 2–3 s more, while the tab warms its other
languages.

## How it drives Warsha

The daemon uses only video mode's API, `window.__warshaVideo` (`load`, `run`, `show`), plus two
things a student can see and do: it reads the run state in the status bar, and it presses Stop. Video mode exists only with `?video=1`, so a
student's tab is unchanged; `tools/qa/video-mode-check.mjs` checks this.

## Tests

```bash
npm test                     # unit tests: project reading, entry choice, static server, control API, build cache, formatting
WARSHA_E2E=1 npm test        # plus end to end through a real daemon and Warsha (Java with stdin, Python, a shot, status)
npm run typecheck            # tsc --checkJs over the CLI
```
