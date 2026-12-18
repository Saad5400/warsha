// @ts-check
/** Human-readable text for results: the CLI prints it, the MCP server returns it as the tool's text. */

/** @typedef {import('./tab.mjs').RunResult} RunResult */
/** @typedef {{ class: string, passed: number, failed: number, skipped: number, ms: number, tests: { name: string, status: string, ms: number, message?: string }[] }} TestReport */

const s = (/** @type {number | null | undefined} */ ms) => (ms == null ? '?' : `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`)

/** @param {RunResult} r */
function stoppedLine(r) {
  if (r.stopped === 'stdin') return 'stopped: the program waited for input it was not given (pass stdin, one line per prompt)'
  if (r.stopped === 'timeout') return 'stopped: still running when the timeout ran out'
  return null
}

/** One line: what ran, how it ended, how long it took. @param {RunResult} r */
export function runSummary(r) {
  const exit = r.exitCode == null ? '' : ` · exit ${r.exitCode}`
  return `── ${r.entry} · ${r.status}${exit} · run ${s(r.durationMs)} · wall ${s(r.wallMs)} (${r.warm ? 'warm' : 'cold'} ${r.lang}) · tab ${r.tab}`
}

/** @param {TestReport} t */
export function testReport(t) {
  const lines = [`JUnit ${t.class}: ${t.passed} passed, ${t.failed} failed, ${t.skipped} skipped (${t.ms} ms)`]
  for (const c of t.tests) if (c.status !== 'passed') lines.push(`  ${c.status === 'failed' ? '✘' : '–'} ${c.name}${c.message ? ` — ${c.message.split('\n')[0]}` : ''}`)
  return lines.join('\n')
}

/** @param {RunResult & { skipped?: { path: string, reason: string }[] }} r */
export function formatRun(r) {
  const out = [r.text.replace(/\n+$/, ''), runSummary(r)]
  const stop = stoppedLine(r)
  if (stop) out.push(stop)
  if (r.tests) out.push(testReport(/** @type {TestReport} */ (r.tests)))
  for (const k of r.skipped ?? []) out.push(`not imported: ${k.path} (${k.reason})`)
  return out.join('\n')
}

/** @param {ReturnType<typeof import('./ops.mjs').summarize>} t @param {{ transcripts?: boolean }} [o] */
export function formatTests(t, o = {}) {
  const out = []
  for (const r of t.results) {
    const rep = /** @type {TestReport | null} */ (r.tests)
    const where = `${r.project}/${r.entry}`
    if (rep) out.push(`${rep.failed ? '✘' : '✔'} ${where}: ${rep.passed} passed, ${rep.failed} failed, ${rep.skipped} skipped · ${rep.ms} ms in the JVM · wall ${s(r.wallMs)} (${r.warm ? 'warm' : 'cold'})`)
    else out.push(`✘ ${where}: no JUnit report (${r.status}${r.exitCode == null ? '' : `, exit ${r.exitCode}`})`)
    if (rep) for (const c of rep.tests) if (c.status !== 'passed') out.push(`    ${c.status === 'failed' ? '✘' : '–'} ${c.name}${c.message ? ` — ${c.message.split('\n')[0]}` : ''}`)
    const stop = stoppedLine(r)
    if (stop) out.push(`    ${stop}`)
    if (o.transcripts || !rep) out.push(r.text.replace(/\n+$/, '').replace(/^/gm, '    | '))
  }
  out.push(`${t.ok ? 'OK' : 'FAILED'}: ${t.total.classes} test class${t.total.classes === 1 ? '' : 'es'}, ${t.total.passed} passed, ${t.total.failed} failed, ${t.total.skipped} skipped`)
  if (t.note) out.push(t.note)
  return out.join('\n')
}

/** @param {any} st */
export function formatStatus(st) {
  if (!st.running) return 'warsha daemon: not running (the next run/test/shot starts it)'
  const out = [`warsha daemon ${st.pid}: ${st.phase}, up ${st.uptimeS} s, idle ${st.idleS} s (stops after ${st.idleMinutes} min idle)`]
  if (st.error) out.push(`error: ${st.error}`)
  if (st.build) out.push(`build: ${st.build.key}${st.repo ? ` from ${st.repo}` : ''}`)
  for (const t of st.tabs ?? [])
    out.push(`tab ${t.id} ${t.state.padEnd(8)} ${t.origin}  warm: ${t.warm.join(', ') || '—'}  runs: ${t.runs}${t.bootMs != null ? `  boot ${s(t.bootMs)}` : ''}${t.error ? `  error: ${t.error}` : ''}`)
  if (st.queued) out.push(`queued calls: ${st.queued}`)
  const b = st.browser, m = st.system
  if (b || m) out.push(`memory: browser ${b ? `${b.rssMb} MB in ${b.processes} processes` : '—'} · box ${m ? `${m.availableMb} of ${m.totalMb} MB available` : '—'}`)
  out.push(`log: ${st.log}`)
  return out.join('\n')
}
