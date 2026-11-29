// Run against a disposable English-language emulator with the debug APK installed.
// ANDROID_SERIAL=emulator-5554 node tools/qa/mobile-android.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { deflateRawSync } from 'node:zlib'
import { chromium } from 'playwright-core'
import { setTimeout as delay } from 'node:timers/promises'

const serial = process.env.ANDROID_SERIAL
if (!serial?.startsWith('emulator-')) throw new Error('Select a QA emulator with ANDROID_SERIAL')
const adb = (...args) => execFileSync(process.env.ADB || 'adb', ['-s', serial, ...args], { encoding: 'utf8' })
const pkg = 'sa.sb.warsha'
function openProject(file, code) {
  const payload = { v: 1, n: 'Mobile QA ' + file, e: file, f: [[file, code]], d: [] }
  const hash = deflateRawSync(JSON.stringify(payload)).toString('base64url')
  adb('shell', 'am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-d',
    'https://warsha.sb.sa/#share=' + hash, '-n', pkg + '/.MainActivity')
}

const ports = []
let browser
async function attach() {
  const pid = adb('shell', 'pidof', pkg).trim()
  assert.match(pid, /^\d+$/)
  const port = adb('forward', 'tcp:0', 'localabstract:webview_devtools_remote_' + pid).trim()
  ports.push(port)
  const endpoint = 'http://127.0.0.1:' + port
  const deadline = Date.now() + 60000
  while (Date.now() < deadline) {
    if (await fetch(endpoint + '/json/list').then((r) => r.json()).then((tabs) => tabs.length > 0).catch(() => false)) break
    await delay(300)
  }
  browser = await chromium.connectOverCDP(endpoint)
  return browser.contexts()[0].pages()[0]
}
try {
  openProject('main.py', "print('device input?')\nprint('answer=' + input())")
  const page = await attach()
  await page.locator('.cm-content').first().waitFor({ timeout: 60000 })
  assert.deepEqual(await page.evaluate(() => [window.Capacitor.getPlatform(), crossOriginIsolated,
    typeof SharedArrayBuffer, !!navigator.storage?.getDirectory]), ['android', true, 'function', true])
  const run = () => page.getByRole('button', { name: /^Run\b(?! and Debug)/ }).first().click()
  const output = page.getByLabel('Program output')
  await run()
  await output.getByText('device input?', { exact: false }).first().waitFor({ timeout: 120000 })
  const stdin = page.getByLabel('Program input')
  await stdin.fill('42')
  adb('shell', 'input', 'keyevent', 'KEYCODE_ENTER')
  await output.getByText('answer=42', { exact: false }).first().waitFor({ timeout: 30000 })
  console.log('PASS native project link, storage, isolation and interactive Python')

  openProject('Program.cs', 'using System; class Program { static void Main() { Console.WriteLine(6 * 7); } }')
  await page.waitForFunction(() => document.querySelector('.cm-content')?.textContent.includes('6 * 7'))
  await run()
  await output.getByText('42', { exact: true }).first().waitFor({ timeout: 120000 })
  console.log('PASS warm native link and bundled C# compiler')

  openProject('main.ts', "const result: number = 6 * 7; console.log('ts=' + result)")
  await page.waitForFunction(() => document.querySelector('.cm-content')?.textContent.includes('const result: number'))
  await run()
  await output.getByText('ts=42', { exact: true }).first().waitFor({ timeout: 60000 })
  openProject('index.html', '<!doctype html><html><body><h1>Warsha preview QA</h1></body></html>')
  await page.waitForFunction(() => document.querySelector('.cm-content')?.textContent.includes('Warsha preview QA'))
  await run()
  await page.frameLocator('iframe[title="Preview"]').getByRole('heading', { name: 'Warsha preview QA' }).waitFor({ timeout: 30000 })
  console.log('PASS TypeScript and sandboxed web preview')

  const range = await page.evaluate(async () => {
    const expected = new Uint8Array(await (await fetch('/warsha-boot.jar')).arrayBuffer()).slice(100, 113)
    const reply = await fetch('/warsha-boot.jar', { headers: { Range: 'bytes=100-112' } })
    const bytes = new Uint8Array(await reply.arrayBuffer())
    return reply.status === 206 && String(bytes) === String(expected)
  })
  assert.ok(range, 'Compiler JAR range must return exactly the requested bytes')

  adb('shell', 'am', 'force-stop', pkg)
  adb('shell', 'am', 'start', '-W', '-n', pkg + '/.MainActivity')
  const reopened = await attach()
  await reopened.getByText('Mobile QA main.py', { exact: true }).first().waitFor({ timeout: 60000 })
  console.log('PASS compiler byte ranges and project persistence across a process restart')
} finally {
  await browser?.close().catch(() => {})
  for (const port of ports) adb('forward', '--remove', 'tcp:' + port)
}
