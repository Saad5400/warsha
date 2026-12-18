#!/usr/bin/env node
// @ts-check
/**
 * warsha — run, test and screenshot code in the real Warsha IDE, through a warm local daemon.
 * See tools/cli/README.md.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { serve, serveDefaults } from '../src/daemon.mjs'
import { findDaemon } from '../src/client.mjs'
import { formatRun, formatStatus, formatTests } from '../src/format.mjs'
import { runCode, runTests, screenshot, status, stopDaemon } from '../src/ops.mjs'

const HELP = `warsha — run code in the real Warsha IDE (a warm headless Warsha kept by a local daemon)

  warsha run  <dir|files…> [--entry X.java] [--stdin <file|->] [--timeout <s>] [--json]
  warsha test <dir>        [--timeout <s>] [--verbose] [--json]
  warsha shot <dir|files…> [--entry X] [--state <json|file>] [--run] [--stdin <file|->]
                           [--size WxH] [-o out.png] [--json]
  warsha status [--json]
  warsha stop
  warsha serve [--tabs N] [--idle <min>] [--repo <checkout>] [--dist <build dir>] [--warm java,junit,python]
               [--min-free-mb N] [--size WxH] [--scale X] [--font N]
  warsha mcp                the MCP server (stdio), for Claude Code: claude mcp add warsha -- warsha mcp

The first call starts the daemon (it builds Warsha once per commit, then boots a JVM: about a minute
cold); later calls reuse its warm tabs. It stops after 30 idle minutes, or on \`warsha stop\`.
Exit status: run → the program's exit code (124 if it was stopped); test → 0 only if every test passed; 2 on an error.`

const say = (/** @type {string} */ m) => process.stderr.write(`warsha: ${m}\n`)
const onStart = (/** @type {string} */ log) => say(`starting the daemon (a cold start builds Warsha and boots the JVM; log: ${log})`)

/** @param {string | undefined} v */
function readStdinArg(v) {
  if (v === undefined) return undefined
  return readFileSync(v === '-' ? 0 : resolve(v), 'utf8')
}
/** @param {string | undefined} v @returns {{ width?: number, height?: number }} */
function size(v) {
  if (!v) return {}
  const m = /^(\d+)x(\d+)$/.exec(v)
  if (!m) throw new Error(`--size wants WxH, like 1280x800 (got ${v})`)
  return { width: Number(m[1]), height: Number(m[2]) }
}
/** @param {string | undefined} v */
const num = (v) => (v === undefined ? undefined : Number(v))

async function main() {
  const [cmd, ...rest] = process.argv.slice(2)
  const { values: a, positionals: paths } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      json: { type: 'boolean' },
      entry: { type: 'string' },
      stdin: { type: 'string' },
      timeout: { type: 'string' },
      state: { type: 'string' },
      run: { type: 'boolean' },
      output: { type: 'string', short: 'o' },
      size: { type: 'string' },
      verbose: { type: 'boolean', short: 'v' },
      tabs: { type: 'string' },
      idle: { type: 'string' },
      repo: { type: 'string' },
      dist: { type: 'string' },
      warm: { type: 'string' },
      'min-free-mb': { type: 'string' },
      scale: { type: 'string' },
      font: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  const json = (/** @type {unknown} */ v) => process.stdout.write(JSON.stringify(v, null, 2) + '\n')
  if (a.help) {
    process.stdout.write(HELP + '\n')
    return 0
  }

  switch (cmd) {
    case 'run': {
      const r = await runCode({ paths, entry: a.entry, stdin: readStdinArg(a.stdin), timeoutS: num(a.timeout) }, { onStart })
      if (a.json) json(r)
      else process.stdout.write(formatRun(r) + '\n')
      return r.stopped ? 124 : (r.exitCode ?? (r.status === 'ok' ? 0 : 1))
    }
    case 'test': {
      const t = await runTests({ paths, timeoutS: num(a.timeout) }, { onStart })
      if (a.json) json(t)
      else process.stdout.write(formatTests(t, { transcripts: a.verbose }) + '\n')
      return t.ok ? 0 : 1
    }
    case 'shot': {
      const state = a.state === undefined ? null : JSON.parse(a.state.trim().startsWith('{') ? a.state : readFileSync(resolve(a.state), 'utf8'))
      const r = await screenshot({ paths, entry: a.entry, state, run: a.run, stdin: readStdinArg(a.stdin), timeoutS: num(a.timeout), ...size(a.size) }, { onStart })
      const out = resolve(a.output ?? join(tmpdir(), `warsha-shot-${Date.now()}.png`))
      writeFileSync(out, Buffer.from(r.png, 'base64'))
      const { png: _png, ...meta } = r
      if (a.json) json({ file: out, ...meta })
      else {
        process.stdout.write(`${out}  (${r.width}×${r.height} CSS px at ${r.scale}×, ${r.entry})\n`)
        if (r.run) process.stdout.write(formatRun(r.run) + '\n')
      }
      return 0
    }
    case 'status': {
      const st = await status()
      if (a.json) json(st)
      else process.stdout.write(formatStatus(st) + '\n')
      return 0
    }
    case 'stop': {
      const r = await stopDaemon()
      say(r.stopped ? `stopped the daemon (pid ${r.pid})` : 'no daemon was running')
      return 0
    }
    case 'serve': {
      const running = await findDaemon()
      if (running) {
        say(`a daemon is already running (pid ${running.pid}); \`warsha stop\` first to start another`)
        return 0
      }
      const d = serveDefaults()
      const g = { ...d.geometry, ...size(a.size) }
      if (a.scale) g.scale = Number(a.scale)
      if (a.font) {
        g.font = Number(a.font)
        g.consoleFont = +(g.font * 34.5 / 39).toFixed(2)
      }
      await serve({
        ...d,
        tabs: a.tabs ? Math.max(1, Math.min(4, Number(a.tabs))) : d.tabs,
        idleMinutes: a.idle ? Number(a.idle) : d.idleMinutes,
        repo: a.repo ? resolve(a.repo) : d.repo,
        dist: a.dist ? resolve(a.dist) : d.dist,
        warm: a.warm !== undefined ? a.warm.split(',').map((x) => x.trim()).filter(Boolean) : d.warm,
        minFreeMb: a['min-free-mb'] ? Number(a['min-free-mb']) : d.minFreeMb,
        geometry: g,
      })
      return null // keeps running
    }
    case 'mcp': {
      await import('./warsha-mcp.mjs')
      return null
    }
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      process.stdout.write(HELP + '\n')
      return 0
    default:
      say(`unknown command: ${cmd}\n\n${HELP}`)
      return 2
  }
}

main().then(
  (code) => {
    if (code !== null) process.exitCode = code
  },
  (e) => {
    say(String(e?.message ?? e))
    process.exitCode = 2
  },
)
