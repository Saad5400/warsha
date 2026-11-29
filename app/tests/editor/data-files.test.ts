/**
 * JSON validation (VS Code's wording, exact positions), JSON formatting, and the
 * CSV splitting behind Rainbow CSV colouring and the table preview.
 * Run with: `npm run test:editor`
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { checkJson, formatJson, stripComments } from '../../src/editor/jsonCheck.ts'
import { splitFields, fieldValue, parseDelimited } from '../../src/editor/csv.ts'
import { resolveRelative } from '../../src/components/previewPaths.ts'

const msgs = (text: string, jsonc = false) => checkJson(text, jsonc).map((p) => `${p.severity}:${p.message}@${p.from}`)

test('valid JSON has no problems', () => {
  assert.deepEqual(msgs('{"a": [1, 2.5e3, -0, true, null, "x\\n"], "b": {}}'), [])
  assert.deepEqual(msgs(''), [])
})

test('a missing comma is one error, at the next property', () => {
  const text = '{\n  "a": 1\n  "b": 2\n}'
  assert.deepEqual(msgs(text), [`error:Expected comma@${text.indexOf('"b"')}`])
})

test('reading on past a missing comma finds the next problem too', () => {
  const text = '{\n  "a": 1\n  "b": [1 2],\n}'
  assert.deepEqual(msgs(text), [
    `error:Expected comma@${text.indexOf('"b"')}`,
    `error:Expected comma@${text.indexOf('2]')}`,
    `error:Trailing comma@${text.lastIndexOf(',')}`,
  ])
})

test('trailing comma: error in JSON, warning in JSONC', () => {
  assert.deepEqual(msgs('[1, 2,]'), ['error:Trailing comma@5'])
  assert.deepEqual(msgs('{"a": 1,}', true), ['warning:Trailing comma@7'])
})

test('comments: refused in JSON, fine in JSONC', () => {
  assert.deepEqual(msgs('// hi\n{}'), ['error:Comments are not permitted in JSON.@0'])
  assert.deepEqual(msgs('// hi\n{/* x */}', true), [])
})

test('unquoted and single-quoted keys, duplicates, bad values', () => {
  assert.deepEqual(msgs('{a: 1}'), ['error:Property keys must be doublequoted@1'])
  assert.deepEqual(msgs("{'a': 1}"), ['error:Property keys must be doublequoted@1'])
  assert.deepEqual(msgs('{"a": 1, "a": 2}'), ['warning:Duplicate object key@9'])
  assert.deepEqual(msgs('{"a": }'), ['error:Value expected@6'])
  assert.deepEqual(msgs('{"a": 1} x'), ['error:End of file expected.@9'])
  assert.deepEqual(msgs('{"a": 01}'), ['error:Invalid number format.@6'])
})

test('an unclosed brace points at the brace', () => {
  assert.deepEqual(msgs('{"a": [1, 2]'), ["error:Expected '}' — this brace is never closed@0"])
})

test('formatJson keeps the indent asked for and the final newline', () => {
  assert.equal(formatJson('{"a":[1,2]}\n', 2), '{\n  "a": [\n    1,\n    2\n  ]\n}\n')
  assert.throws(() => formatJson('{"a":}'))
  assert.equal(stripComments('{"u": "http://x,]", // c\n "b": 1,}'), '{"u": "http://x,]",     \n "b": 1 }')
})

test('CSV fields honour quotes', () => {
  const line = 'a,"b, c","say ""hi""",,d'
  const fields = splitFields(line, ',').map(([x, y]) => line.slice(x, y))
  assert.deepEqual(fields, ['a', '"b, c"', '"say ""hi"""', '', 'd'])
  assert.equal(fieldValue('"say ""hi"""'), 'say "hi"')
  assert.deepEqual(parseDelimited('h1,h2\r\n1,"two\nlines"\n3,4\n', ','), [['h1', 'h2'], ['1', 'two\nlines'], ['3', '4']])
  assert.deepEqual(parseDelimited('a\tb\n1\t2', '\t'), [['a', 'b'], ['1', '2']])
})

test('markdown preview resolves relative paths inside the project', () => {
  assert.equal(resolveRelative('docs/guide.md', 'img/a.png'), 'docs/img/a.png')
  assert.equal(resolveRelative('docs/guide.md', '../README.md#top'), 'README.md')
  assert.equal(resolveRelative('guide.md', '../../etc'), null)
  assert.equal(resolveRelative('docs/guide.md', '/data.csv'), 'data.csv')
})
