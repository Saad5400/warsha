// @ts-check
/** src/ops.mjs, src/format.mjs, src/build.mjs and src/client.mjs — the parts that need no browser. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stdinLines, summarize } from '../src/ops.mjs'
import { formatRun, formatStatus, formatTests } from '../src/format.mjs'
import { buildKey, pruneBuilds } from '../src/build.mjs'
import { findDaemon } from '../src/client.mjs'
import { files } from '../src/paths.mjs'

const run = (/** @type {Partial<import('../src/tab.mjs').RunResult>} */ o = {}) => ({ entry: 'Main.java', lang: 'java', status: 'ok', exitCode: 0, durationMs: 120, loadMs: 50, wallMs: 900, text: 'hi\n', tests: null, stopped: null, warm: true, tab: 1, ...o })
const report = (failed = 0) => ({ class: 'CalcTest', passed: 2, failed, skipped: 0, ms: 300, tests: [{ name: 'a()', status: 'passed', ms: 1 }, { name: 'b()', status: failed ? 'failed' : 'passed', ms: 1, ...(failed ? { message: 'expected: <1> but was: <2>\n\tat x' } : {}) }] })

test('stdin is handed over a line per prompt', () => {
  assert.deepEqual(stdinLines(undefined), [])
  assert.deepEqual(stdinLines('a\nb\n'), ['a', 'b'])
  assert.deepEqual(stdinLines('a\r\nb'), ['a', 'b'])
  assert.deepEqual(stdinLines('\n'), [''])
  assert.deepEqual(stdinLines(['x', 'y']), ['x', 'y'])
})

test('a test run is OK only when every class reported and nothing failed; a build without JUnit says so', () => {
  const ok = summarize([{ ...run({ tests: report() }), project: 'p' }, { ...run({ tests: report() }), project: 'q' }])
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.total, { classes: 2, passed: 4, failed: 0, skipped: 0 })
  const bad = summarize([{ ...run({ tests: report(1), exitCode: 1 }), project: 'p' }])
  assert.equal(bad.ok, false)
  assert.equal(bad.total.failed, 1)
  const none = summarize([{ ...run({ status: 'failed', exitCode: 1 }), project: 'p' }])
  assert.equal(none.ok, false)
  assert.equal(none.junit, false)
  assert.match(String(none.note), /runs JUnit/)
  assert.match(formatTests(bad), /✘ p\/Main.java: 2 passed, 1 failed[\s\S]*✘ b\(\) — expected: <1> but was: <2>\nFAILED/)
})

test('a run prints its transcript, then one line on how it ended, then why it was stopped', () => {
  assert.equal(formatRun(run()), 'hi\n── Main.java · ok · exit 0 · run 0.12 s · wall 0.90 s (warm java) · tab 1')
  const stopped = formatRun({ ...run({ status: 'stopped', exitCode: null, stopped: 'stdin', warm: false }), skipped: [{ path: 'x.png', reason: 'binary' }] })
  assert.match(stopped, /· stopped · run 0.12 s · wall 0.90 s \(cold java\)/)
  assert.match(stopped, /waited for input it was not given/)
  assert.match(stopped, /not imported: x.png \(binary\)/)
  assert.match(formatRun(run({ tests: report(1) })), /JUnit CalcTest: 2 passed, 1 failed, 0 skipped \(300 ms\)\n  ✘ b\(\) — expected: <1> but was: <2>$/)
  assert.match(formatStatus({ running: false }), /not running/)
})

test('the build key is the commit, plus a hash of uncommitted changes to the build inputs only', () => {
  const repo = mkdtempSync(join(tmpdir(), 'warsha-cli-git-'))
  const git = (/** @type {string[]} */ ...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' })
  git('init', '-q')
  mkdirSync(join(repo, 'app'))
  mkdirSync(join(repo, 'tools'))
  writeFileSync(join(repo, 'app', 'a.ts'), '1')
  git('add', '.')
  git('commit', '-qm', 'x')
  const sha = git('rev-parse', 'HEAD').trim().slice(0, 12)
  assert.equal(buildKey(repo), sha)
  writeFileSync(join(repo, 'tools', 'cli.mjs'), 'x')
  assert.equal(buildKey(repo), sha, 'tools/ is not a build input')
  writeFileSync(join(repo, 'app', 'a.ts'), '2')
  const dirty = buildKey(repo)
  assert.match(dirty, new RegExp(`^${sha}-dirty-[0-9a-f]{8}$`))
  writeFileSync(join(repo, 'app', 'a.ts'), '3')
  assert.notEqual(buildKey(repo), dirty)
})

test('old builds are pruned: the newest two stay, and the one in use is never deleted', () => {
  const dir = mkdtempSync(join(tmpdir(), 'warsha-cli-builds-'))
  const names = ['a', 'b', 'c', 'd']
  names.forEach((n, i) => {
    mkdirSync(join(dir, n))
    utimesSync(join(dir, n), 1000 + i, 1000 + i)
  })
  mkdirSync(join(dir, 'e.tmp-999999999'))
  pruneBuilds(dir, 'a')
  assert.deepEqual(['a', 'b', 'c', 'd', 'e.tmp-999999999'].map((n) => existsSync(join(dir, n))), [true, false, false, true, false])
})

test('no daemon: findDaemon is null for a missing or stale daemon.json', async () => {
  const sf = files(mkdtempSync(join(tmpdir(), 'warsha-cli-home-')))
  assert.equal(await findDaemon(sf), null)
  writeFileSync(sf.info, JSON.stringify({ pid: 999999999, port: 1, token: 'x' }))
  assert.equal(await findDaemon(sf), null)
})
