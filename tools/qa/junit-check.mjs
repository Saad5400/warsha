/* JUnit 5 in Java projects, end to end in Chrome against a served build.
 *
 *   cd app && npm run build && npx vite preview --port 8160 --strictPort --host 127.0.0.1
 *   cd tools/qa && WARSHA_URL=http://127.0.0.1:8160/ CHROME=... node junit-check.mjs
 *
 * Projects are seeded through #share= links. Asserts: a test class with no
 * main is offered as the Run target; Run prints the IDE-style report (a ✔/✘
 * line per test, the failure under a failed one, the summary); assertEquals,
 * assertTrue and assertThrows (with a lambda) pass and fail correctly; a
 * failure exits 1, a clean pass exits 0; a project mixing Main.java and a test
 * runs main by default; a plain project without JUnit still runs (no JUnit on
 * its classpath). JUNIT_DIR=<dir of *Test.java> also runs every test file found
 * there (e.g. the lab 6 answers) and prints its report; JUNIT_ONLY=1 runs just
 * those, skipping the built-in checks. */
import { chromium } from 'playwright-core'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'

const BASE = process.env.WARSHA_URL ?? 'http://127.0.0.1:8086/'
const CHROME = process.env.CHROME ?? '/usr/bin/google-chrome'

const results = []
const check = (name, ok, detail = '') => {
  results.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' :: ' + detail : ''}`)
}

function shareUrl(name, entry, files) {
  const payload = { v: 1, n: name, e: entry, f: files, d: [] }
  const data = deflateRawSync(Buffer.from(JSON.stringify(payload)), { level: 9 })
    .toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `${BASE}#share=${data}`
}

const CALC = `import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class Calculator {
    public int add(int a, int b) { return a + b; }
    public int divide(int a, int b) { return a / b; }
}

public class CalculatorTest {
    Calculator calc = new Calculator();

    @Test
    public void testAdd() { assertEquals(10, calc.add(7, 3)); }

    @Test
    public void testDivideByZero() {
        assertThrows(ArithmeticException.class, () -> calc.divide(5, 0));
    }

    @Test
    public void testPositive() { assertTrue(calc.add(1, 1) > 0); }
}
`
const BROKEN = CALC.replace('assertEquals(10, calc.add(7, 3))', 'assertEquals(11, calc.add(7, 3))')
  .replace('assertThrows(ArithmeticException.class, () -> calc.divide(5, 0))', 'assertThrows(IllegalStateException.class, () -> calc.divide(5, 0))')
const MAIN = `public class Main {
    public static void main(String[] args) {
        System.out.println("MAIN-RAN " + new Calculator().add(2, 3));
    }
}
`

const profile = mkdtempSync(join(tmpdir(), 'warsha-junit-'))
const ctx = await chromium.launchPersistentContext(profile, {
  executablePath: CHROME, headless: true, viewport: { width: 1280, height: 900 },
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
const page = ctx.pages()[0] ?? (await ctx.newPage())
const output = () => page.evaluate(() => document.querySelector('[aria-label="Program output"]')?.innerText ?? '')

async function open(url, expect) {
  await page.goto(url, { waitUntil: 'load' })
  await page.waitForFunction(() => self.crossOriginIsolated === true, null, { timeout: 60000 })
  await page.waitForSelector('.cm-content', { timeout: 90000 })
  await page.waitForFunction((t) => document.querySelector('.cm-content')?.textContent?.includes(t), expect, { timeout: 60000 })
}

/** Runs the Run button's target and returns { text, label, ms } once the run ended. */
async function run() {
  const btn = page.getByRole('button', { name: /^Run \S+\.java$/ })
  await btn.waitFor({ timeout: 60000 })
  const label = await btn.getAttribute('aria-label') ?? (await btn.textContent())
  const t0 = Date.now()
  await btn.click()
  await page.waitForFunction(() => /Finished|exit code/.test(document.querySelector('[aria-label="Program output"]')?.innerText ?? ''), null, { timeout: 240000 })
  const ms = Date.now() - t0
  await page.waitForTimeout(700)
  return { text: await output(), label, ms }
}

let r
if (!process.env.JUNIT_ONLY) {
// 1. A passing test class, alone in its project.
await open(shareUrl('junit-pass', 'CalculatorTest.java', [['CalculatorTest.java', CALC]]), 'CalculatorTest')
r = await run()
console.log(r.text.replace(/^/gm, '    | '))
check('a test class with no main is the Run target', /CalculatorTest\.java/.test(r.label ?? ''), r.label)
check('report names the class', /^CalculatorTest$/m.test(r.text))
check('assertEquals test passes', /✔ testAdd\(\)/.test(r.text))
check('assertThrows with a lambda passes', /✔ testDivideByZero\(\)/.test(r.text))
check('assertTrue test passes', /✔ testPositive\(\)/.test(r.text))
check('summary: all passed', /Tests passed: 3 of 3 tests/.test(r.text))
check('clean pass exits 0', /exit code 0/.test(r.text))
console.log(`    (cold run incl. engine boot: ${(r.ms / 1000).toFixed(1)} s)`)
r = await run()
console.log(`    (second run, unchanged: ${(r.ms / 1000).toFixed(2)} s)`)
check('second run reports again', /Tests passed: 3 of 3 tests/.test(r.text))

// 2. Failing assertions.
await open(shareUrl('junit-fail', 'CalculatorTest.java', [['CalculatorTest.java', BROKEN]]), 'assertEquals(11')
r = await run()
console.log(r.text.replace(/^/gm, '    | '))
check('failed assertEquals is ✘ with expected/actual', /✘ testAdd\(\)[\s\S]*expected: <11> but was: <10>/.test(r.text))
check('failure points at the student frame', /at CalculatorTest\.testAdd\(CalculatorTest\.java\)/.test(r.text))
check('wrong exception type fails assertThrows', /✘ testDivideByZero\(\)[\s\S]*Unexpected exception type thrown/.test(r.text))
check('summary counts the failures', /Tests failed: 2, passed: 1 of 3 tests/.test(r.text))
check('a failure exits 1', /exit code 1/.test(r.text))

// 3. Main.java beside a test: Run's default is the program.
await open(shareUrl('junit-mixed', null, [['Main.java', MAIN], ['CalculatorTest.java', CALC]]), 'MAIN-RAN')
r = await run()
check('a project with Main.java and a test runs main by default', /MAIN-RAN 5/.test(r.text) && !/Tests passed/.test(r.text), r.label)

// 3b. A class whose only tests are @ParameterizedTest is still a test class.
// (@CsvSource, not @ValueSource: under CheerpJ a @ValueSource test fails with a
// bare ClassCastException inside JUnit; see runtimes/java/INTEGRATION.md.)
const PARAM = `import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import static org.junit.jupiter.api.Assertions.*;

public class SumTest {
    @ParameterizedTest
    @CsvSource({"1, 2, 3", "2, 2, 4", "5, -5, 0"})
    void adds(int a, int b, int sum) { assertEquals(sum, a + b); }
}
`
await open(shareUrl('junit-param', 'SumTest.java', [['SumTest.java', PARAM]]), 'SumTest')
r = await run()
check('a @ParameterizedTest-only class is a Run target and runs each case', /SumTest\.java/.test(r.label ?? '') && /Tests passed: 3 of 3 tests/.test(r.text), r.label + ' :: ' + r.text.slice(-200))

// 4. No JUnit at all: unaffected.
await open(shareUrl('plain', 'Main.java', [['Main.java', 'public class Main { public static void main(String[] a) { System.out.println("PLAIN-OK"); } }']]), 'PLAIN-OK')
r = await run()
check('a project without JUnit still runs', /PLAIN-OK/.test(r.text) && /exit code 0/.test(r.text))
}

// 5. Optional: every *Test.java under JUNIT_DIR, each as its own project.
if (process.env.JUNIT_DIR) {
  const walk = (dir) => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? walk(p) : n.endsWith('Test.java') ? [p] : []
  })
  for (const path of walk(process.env.JUNIT_DIR)) {
    const name = path.split('/').pop()
    const src = readFileSync(path, 'utf8')
    await open(shareUrl(name, name, [[name, src]]), name.replace('.java', ''))
    r = await run()
    console.log(`\n=== ${path} (${(r.ms / 1000).toFixed(2)} s)\n${r.text}`)
    check(`${name}: all tests pass`, /Tests passed: (\d+) of \1 tests?/.test(r.text) && /exit code 0/.test(r.text))
  }
}

await ctx.close()
rmSync(profile, { recursive: true, force: true })
const failed = results.filter((x) => !x).length
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed ? 1 : 0)
