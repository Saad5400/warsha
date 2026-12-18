// @ts-check
/** src/daemon.mjs — the control API (with a stand-in pool) and the settings a daemon starts with. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createControlServer, firstFirst, serveDefaults } from '../src/daemon.mjs'
import { httpCall } from '../src/client.mjs'

async function start(/** @type {any} */ pool) {
  const calls = { activity: /** @type {number[]} */ ([]), stopped: 0 }
  const server = createControlServer({
    token: 'secret',
    pool: async () => pool,
    info: () => ({ pid: 1, phase: 'running' }),
    onActivity: (d) => calls.activity.push(d),
    onStop: () => calls.stopped++,
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)))
  const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port
  return { server, calls, info: { pid: 1, port, token: 'secret' } }
}

test('calls need the token; work goes to the pool and counts as activity; status and health do not', async (t) => {
  /** @type {unknown[]} */
  const seen = []
  const pool = {
    run: async (/** @type {unknown} */ req) => (seen.push(['run', req]), { status: 'ok', text: 'hi\n' }),
    test: async (/** @type {unknown} */ req) => (seen.push(['test', req]), []),
    shot: async () => {
      throw new Error('no editor')
    },
    status: () => ({ tabs: [] }),
  }
  const { server, calls, info } = await start(pool)
  t.after(() => server.close())

  await assert.rejects(httpCall({ ...info, token: 'wrong' }, 'GET', '/health'), /bad token/)
  assert.deepEqual(await httpCall(info, 'GET', '/health'), { ok: true, pid: 1, phase: 'running' })
  assert.deepEqual(await httpCall(info, 'GET', '/status'), { pid: 1, phase: 'running', tabs: [] })
  assert.deepEqual(calls.activity, [])

  assert.deepEqual(await httpCall(info, 'POST', '/run', { entry: 'Main.java' }), { status: 'ok', text: 'hi\n' })
  assert.deepEqual(seen, [['run', { entry: 'Main.java' }]])
  assert.deepEqual(calls.activity, [1, -1])
  await assert.rejects(httpCall(info, 'POST', '/shot', {}), /no editor/)
  await assert.rejects(httpCall(info, 'POST', '/nope', {}), /no such call/)

  assert.deepEqual(await httpCall(info, 'POST', '/stop'), { ok: true })
  assert.equal(calls.stopped, 1)
})

test('the call that starts the daemon has its language warmed first', () => {
  assert.deepEqual(firstFirst(['java', 'junit', 'python'], 'python'), ['python', 'java', 'junit'])
  assert.deepEqual(firstFirst(['java', 'junit', 'python'], 'junit'), ['junit', 'java', 'python'])
  assert.deepEqual(firstFirst(['java', 'python'], 'web'), ['java', 'python'])
  assert.deepEqual(firstFirst(['java'], undefined), ['java'])
})

test('settings: defaults are the video geometry, two tabs, 30 idle minutes; the environment overrides them', () => {
  const d = serveDefaults({})
  assert.equal(d.tabs, 2)
  assert.equal(d.idleMinutes, 30)
  assert.deepEqual(d.warm, ['java', 'junit', 'python'])
  assert.deepEqual(d.geometry, { width: 827, height: 685, scale: 1.5, font: 26, consoleFont: 23 })
  const e = serveDefaults({ WARSHA_TABS: '9', WARSHA_IDLE_MINUTES: '5', WARSHA_WARM: 'python, java', WARSHA_FIRST: 'java', WARSHA_FONT: '20', WARSHA_DIST: '/x' })
  assert.equal(e.tabs, 4)
  assert.equal(e.idleMinutes, 5)
  assert.deepEqual(e.warm, ['java', 'python'])
  assert.equal(e.geometry.font, 20)
  assert.equal(e.dist, '/x')
})
