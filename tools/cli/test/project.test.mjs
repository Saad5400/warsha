// @ts-check
/** src/project.mjs — how a folder on disk becomes the files Warsha imports, and which file is run. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isTestClass, langOf, pickEntry, readProject, readProjects, resolveEntry, testClasses } from '../src/project.mjs'

/** @param {Record<string, string | Buffer>} tree */
function dir(tree) {
  const root = mkdtempSync(join(tmpdir(), 'warsha-cli-test-'))
  for (const [p, c] of Object.entries(tree)) {
    mkdirSync(join(root, p, '..'), { recursive: true })
    writeFileSync(join(root, p), c)
  }
  return root
}
const f = (/** @type {string} */ name, content = '') => ({ name, content })
const MAIN = 'public class Main { public static void main(String[] a) {} }'
const TEST = 'import org.junit.jupiter.api.Test;\npublic class CalcTest { @Test void t() {} }'

test('a folder is read recursively with / names; junk folders, dotfiles, binaries and build output are left out', () => {
  const root = dir({
    'Main.java': MAIN,
    'util/Helper.java': 'class Helper {}',
    'data/scores.csv': 'a,b\n1,2\n',
    '.hidden': 'x',
    'node_modules/x/index.js': 'x',
    '.git/HEAD': 'x',
    'Main.class': 'x',
    'blob.dat': Buffer.from([1, 0, 2]),
  })
  const p = readProject([root])
  assert.equal(p.root, root)
  assert.deepEqual(p.files.map((x) => x.name), ['Main.java', 'data/scores.csv', 'util/Helper.java'])
  assert.deepEqual(p.skipped, [{ path: 'blob.dat', reason: 'binary' }])
})

test('files are named relative to their common folder', () => {
  const root = dir({ 'a/Main.java': MAIN, 'a/b/Util.java': 'class Util {}' })
  const p = readProject([join(root, 'a/Main.java'), join(root, 'a/b/Util.java')])
  assert.equal(p.root, join(root, 'a'))
  assert.deepEqual(p.files.map((x) => x.name), ['Main.java', 'b/Util.java'])
})

test('a missing path and an empty folder are errors', () => {
  assert.throws(() => readProject(['/nonexistent/warsha-cli']), /ENOENT/)
  assert.throws(() => readProject([dir({ '.only-hidden': 'x' })]), /no text files/)
  assert.throws(() => readProject([]), /no files given/)
})

test('a folder of sub-folders is a folder of projects; any other folder is one project', () => {
  const labs = dir({ 'calculator/CalcTest.java': TEST, 'grades/GradeTest.java': TEST.replace('CalcTest', 'GradeTest'), 'empty/.keep': '' })
  assert.deepEqual(readProjects([labs]).map((p) => p.files.map((x) => x.name)), [['CalcTest.java'], ['GradeTest.java']])
  const one = dir({ 'README.txt': 'x', 'calculator/CalcTest.java': TEST })
  assert.deepEqual(readProjects([one]).map((p) => p.files.map((x) => x.name)), [['README.txt', 'calculator/CalcTest.java']])
})

test('the file to open follows Warsha’s Run order', () => {
  assert.equal(pickEntry([f('Util.java', 'class Util {}'), f('src/Main.java', MAIN), f('App.java', MAIN)]), 'App.java')
  assert.equal(pickEntry([f('CalcTest.java', TEST), f('Calc.java', 'class Calc {}')]), 'CalcTest.java')
  assert.equal(pickEntry([f('Main.java', MAIN), f('CalcTest.java', TEST)]), 'Main.java')
  assert.equal(pickEntry([f('helper.py'), f('pkg/main.py')]), 'pkg/main.py')
  assert.equal(pickEntry([f('b.py'), f('a.py')]), 'a.py')
  assert.equal(pickEntry([f('Shapes.cs', 'class S {}'), f('Program.cs', 'Console.WriteLine(1);')]), 'Program.cs')
  assert.equal(pickEntry([f('util.c', 'int add(int a,int b){return a+b;}'), f('prog.c', 'int main(void){return 0;}')]), 'prog.c')
  assert.equal(pickEntry([f('style.css'), f('about.html'), f('index.html')]), 'index.html')
  assert.equal(pickEntry([f('notes.txt')]), 'notes.txt')
})

test('--entry matches a name exactly or by a unique file name', () => {
  const files = [f('src/Main.java', MAIN), f('a/Util.java'), f('b/Util.java')]
  assert.equal(resolveEntry(files, 'src/Main.java'), 'src/Main.java')
  assert.equal(resolveEntry(files, 'Main.java'), 'src/Main.java')
  assert.equal(resolveEntry(files, './src/Main.java'), 'src/Main.java')
  assert.throws(() => resolveEntry(files, 'Util.java'), /matches several files/)
  assert.throws(() => resolveEntry(files, 'Nope.java'), /not in the project/)
  assert.equal(resolveEntry(files, undefined), 'src/Main.java')
})

test('test classes: @Test (or another JUnit test kind) and org.junit, and no main', () => {
  assert.ok(isTestClass(f('CalcTest.java', TEST)))
  assert.ok(isTestClass(f('EvenTest.java', 'import org.junit.jupiter.params.ParameterizedTest;\nclass EvenTest { @ParameterizedTest void e(int n) {} }')))
  assert.ok(!isTestClass(f('Main.java', TEST + '\n' + MAIN)))
  assert.ok(!isTestClass(f('Ann.java', 'class Ann { @Test void t() {} }')))
  assert.ok(!isTestClass(f('calc_test.py', 'import org.junit\n@Test')))
  assert.deepEqual(testClasses([f('b/BTest.java', TEST), f('ATest.java', TEST), f('Main.java', MAIN)]), ['ATest.java', 'b/BTest.java'])
})

test('the language of an entry', () => {
  assert.deepEqual(['Main.java', 'main.py', 'nb.ipynb', 'Program.cs', 'main.c', 'index.html', 'app.ts'].map(langOf), ['java', 'python', 'python', 'csharp', 'c', 'web', 'web'])
})
