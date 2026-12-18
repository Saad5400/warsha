#!/usr/bin/env node
// @ts-check
/**
 * The warsha MCP server (stdio): run_code, run_tests, screenshot and status, for an agent that wants to
 * try code in the real Warsha IDE. A thin front over src/ops.mjs — the same calls the CLI makes, to the
 * same daemon, which it starts on first use.
 *
 *   claude mcp add warsha -- node /path/to/warsha/tools/cli/bin/warsha-mcp.mjs
 */
import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import * as z from 'zod'
import { formatRun, formatStatus, formatTests } from '../src/format.mjs'
import { runCode, runTests, screenshot, status } from '../src/ops.mjs'

const VERSION = '0.1.0'
const onStart = (/** @type {string} */ log) => process.stderr.write(`warsha: starting the daemon (log: ${log})\n`)

const project = {
  path: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .describe('A project folder, or one or more files (absolute paths are safest). Give this or `files`.'),
  files: z
    .array(z.object({ name: z.string().describe('Path inside the project, e.g. "Main.java" or "data/scores.csv"'), content: z.string() }))
    .optional()
    .describe('The project inline, instead of `path`.'),
}
const runInput = {
  entry: z.string().optional().describe('The file to Run (e.g. "Main.java"). Default: the file Warsha itself would run (a Java main, main.py, …).'),
  stdin: z.string().optional().describe('The program\'s input; each line is typed when the program asks for one. A program that asks for more is stopped and reported.'),
  timeout_s: z.number().positive().optional().describe('Stop the program after this many seconds of running (default 60).'),
}

/** @param {{ path?: string | string[], files?: { name: string, content: string }[] }} a */
function src(a) {
  if (a.files?.length) return { files: a.files }
  if (a.path) return { paths: Array.isArray(a.path) ? a.path : [a.path] }
  throw new Error('give `path` (a folder or files) or `files`')
}

/** @param {(a: any) => Promise<import('@modelcontextprotocol/server').CallToolResult>} fn */
const tool = (fn) => async (/** @type {any} */ a) => {
  try {
    return await fn(a)
  } catch (e) {
    return { content: [{ type: /** @type {const} */ ('text'), text: `warsha: ${String(/** @type {Error} */ (e)?.message ?? e)}` }], isError: true }
  }
}
const text = (/** @type {string} */ t) => ({ type: /** @type {const} */ ('text'), text: t })

function create() {
  const server = new McpServer({ name: 'warsha', version: VERSION })

  server.registerTool(
    'run_code',
    {
      title: 'Run code in Warsha',
      description:
        'Runs a project in the real Warsha IDE (Java via CheerpJ, Python via Pyodide, C#, C, web), exactly as a student\'s Run button does, and returns the console transcript, exit code and timing. Warm runs take about a second; the first call of a session starts the daemon (about a minute).',
      inputSchema: z.object({ ...project, ...runInput }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    tool(async (a) => {
      const r = await runCode({ ...src(a), entry: a.entry, stdin: a.stdin, timeoutS: a.timeout_s }, { onStart })
      return { content: [text(formatRun(r))], isError: false }
    }),
  )

  server.registerTool(
    'run_tests',
    {
      title: 'Run JUnit tests in Warsha',
      description:
        'Runs every JUnit 5 test class of a Java project in Warsha (each the way Warsha runs a test class) and returns passed/failed per test with failure messages. A folder whose sub-folders are projects (lab answers) runs each sub-folder as its own project.',
      inputSchema: z.object({ ...project, timeout_s: runInput.timeout_s }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    tool(async (a) => {
      const t = await runTests({ ...src(a), timeoutS: a.timeout_s }, { onStart })
      return { content: [text(formatTests(t))], isError: false }
    }),
  )

  server.registerTool(
    'screenshot',
    {
      title: 'Screenshot the Warsha IDE',
      description:
        'A PNG of the Warsha IDE with the project open, at the teaching video\'s size: as opened, after a real run (`run: true`), or in an exact video state (`state`: the VideoState of Warsha\'s video mode — doc, caret, top, focus, console, ranges, outTexts). With a state, the boxes Warsha measured are returned too.',
      inputSchema: z.object({
        ...project,
        entry: runInput.entry,
        run: z.boolean().optional().describe('Run the project first, so the console shows its real output.'),
        stdin: runInput.stdin,
        timeout_s: runInput.timeout_s,
        state: z.record(z.string(), z.unknown()).optional().describe('A video-mode state for show(); missing fields default to the open file, scrolled to the top, no caret, no console.'),
        width: z.number().int().positive().optional().describe('Viewport width in CSS px (default: the video\'s 827).'),
        height: z.number().int().positive().optional().describe('Viewport height in CSS px (default: the video\'s 685).'),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    tool(async (a) => {
      const r = await screenshot({ ...src(a), entry: a.entry, run: a.run, stdin: a.stdin, timeoutS: a.timeout_s, state: a.state ?? null, width: a.width, height: a.height }, { onStart })
      const lines = [`${r.entry}: ${r.width}×${r.height} CSS px at ${r.scale}×`]
      if (r.run) lines.push(formatRun(r.run))
      if (r.shown) lines.push(`show() returned: ${JSON.stringify(r.shown)}`)
      return { content: [{ type: 'image', data: r.png, mimeType: 'image/png' }, text(lines.join('\n'))], isError: false }
    }),
  )

  server.registerTool(
    'status',
    {
      title: 'Warsha daemon status',
      description: 'Whether the warsha daemon runs, its build, its tabs (which languages are warm in each) and memory. Never starts it.',
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    tool(async () => ({ content: [text(formatStatus(await status()))], isError: false })),
  )
  return server
}

serveStdio(create, { onerror: (e) => process.stderr.write(`warsha mcp: ${e.message}\n`) })
