// @ts-check
/**
 * End to end, through the real daemon and a real Warsha (skipped unless WARSHA_E2E=1). It uses the
 * daemon you have (or starts one: set WARSHA_REPO / WARSHA_DIST to choose the build it serves).
 *
 *   WARSHA_E2E=1 npm test
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const CLI = fileURLToPath(new URL('../bin/warsha.mjs', import.meta.url))
const skip = process.env.WARSHA_E2E !== '1' && 'set WARSHA_E2E=1 to drive a real Warsha'

/** @param {string[]} args @param {string} [input] @returns {Promise<{ code: number, out: string, err: string }>} */
function cli(args, input) {
  return new Promise((resolve) => {
    const p = execFile(process.execPath, [CLI, ...args], { maxBuffer: 64 * 1024 * 1024 }, (e, out, err) => resolve({ code: e ? Number(e.code ?? 1) : 0, out, err }))
    p.stdin?.end(input ?? '')
  })
}
function project(/** @type {Record<string, string>} */ files) {
  const dir = mkdtempSync(join(tmpdir(), 'warsha-e2e-'))
  for (const [n, c] of Object.entries(files)) writeFileSync(join(dir, n), c)
  return dir
}
const HELLO = 'import java.util.Scanner;\npublic class Main {\n  public static void main(String[] a) {\n    Scanner s = new Scanner(System.in);\n    System.out.print("Name: ");\n    System.out.println("Hello, " + s.nextLine() + "!");\n    System.exit(3);\n  }\n}\n'

test('Java: a real run with stdin, its exit code, and a program that asks for more input than it was given', { skip, timeout: 600_000 }, async () => {
  const dir = project({ 'Main.java': HELLO })
  const r = await cli(['run', dir, '--stdin', '-', '--json'], 'Warsha\n')
  const j = JSON.parse(r.out)
  assert.equal(j.entry, 'Main.java')
  assert.match(j.text, /Name: Warsha\nHello, Warsha!/)
  assert.equal(j.exitCode, 3)
  assert.equal(r.code, 3)
  const starved = await cli(['run', dir])
  assert.equal(starved.code, 124)
  assert.match(starved.out, /waited for input it was not given/)
})

test('Python: a real run; a runtime error exits non-zero with the traceback', { skip, timeout: 600_000 }, async () => {
  const ok = await cli(['run', project({ 'main.py': 'import math\nprint(math.factorial(5))\n' })])
  assert.equal(ok.code, 0)
  assert.match(ok.out, /^120$/m)
  const bad = await cli(['run', project({ 'main.py': 'print(1/0)\n' }), '--json'])
  assert.notEqual(bad.code, 0)
  assert.match(JSON.parse(bad.out).text, /ZeroDivisionError/)
})

test('shot: a PNG of the IDE, and the boxes of a video state', { skip, timeout: 600_000 }, async () => {
  const dir = project({ 'main.py': 'print("hi")\n' })
  const out = join(dir, 'shot.png')
  const r = await cli(['shot', dir, '-o', out, '--json', '--state', JSON.stringify({ caret: 0, ranges: [{ id: 'p', from: 0, to: 5 }] })])
  assert.equal(r.code, 0, r.err)
  const meta = JSON.parse(r.out)
  assert.equal(meta.file, out)
  assert.deepEqual([...readFileSync(out).subarray(1, 4)].map((b) => String.fromCharCode(b)).join(''), 'PNG')
  assert.equal(meta.shown.ranges.p.length, 1)
})

test('status: the daemon with at least one tab', { skip, timeout: 60_000 }, async () => {
  const st = JSON.parse((await cli(['status', '--json'])).out)
  assert.equal(st.running, true)
  assert.ok(st.tabs.length >= 1)
  assert.ok(st.build.key)
})
