/**
 * src/videoModeCore.ts — the pure half of video mode (`?video=1`, src/videoMode.ts).
 *
 * The browser half (a real Warsha driven by load/show/run, and a student's tab without
 * `?video` left untouched) is tools/qa/video-mode-check.mjs. What a frame shows must be a
 * function of the state alone, so the decisions behind it are pinned here: when the mode is
 * on, where the editor scrolls, when the top row counts as cut, how a transcript (figures
 * included) goes back into the console.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

// ConsoleBuffer paces its reveal on animation frames; a Node test has none, and catchUp() flushes anyway.
const g = globalThis as Record<string, unknown>
g.requestAnimationFrame = () => 0
g.cancelAnimationFrame = () => {}
g.window = { setTimeout: () => 0 }
g.document = { visibilityState: 'visible' }

const { ConsoleBuffer } = await import('../../src/console/buffer')
const core = await import('../../src/videoModeCore')
const { videoFlags, wholeRowScrollTop, isCutTop, lineScrollY, consoleScrollDelta, replayConsole, transcriptLines, canWarm, testsOf } = core

test('video mode is on only with ?video=1; nowarm only with it', () => {
  assert.deepEqual(videoFlags(''), { video: false, nowarm: false })
  assert.deepEqual(videoFlags('?record=1'), { video: false, nowarm: false })
  assert.deepEqual(videoFlags('?video=true'), { video: false, nowarm: false })
  assert.deepEqual(videoFlags('?nowarm=1'), { video: false, nowarm: false })
  assert.deepEqual(videoFlags('?video=1'), { video: true, nowarm: false })
  assert.deepEqual(videoFlags('?video=1&nowarm=1'), { video: true, nowarm: true })
})

test('the editor scrolls the least that shows the worked-on range, on whole rows', () => {
  const base = 4, lh = 39, h = 390 // ten rows of 39 px below a 4 px top padding
  const at = (row: number) => base + row * lh
  // Already in view: no movement.
  assert.equal(wholeRowScrollTop({ scrollTop: 0, viewHeight: h, lineHeight: lh, base, aTop: at(2), bBottom: at(3), pad: lh / 2 }), 0)
  // Below the window: scroll down just enough, landing on a row boundary.
  const down = wholeRowScrollTop({ scrollTop: 0, viewHeight: h, lineHeight: lh, base, aTop: at(12), bBottom: at(13), pad: lh / 2 })
  assert.ok(at(13) + lh / 2 <= down + h, 'the range and its padding are inside the window')
  assert.equal((down - base) % lh, 0, 'whole rows')
  assert.equal(down, at(4))
  // Above the window: scroll up to it (the top wins over the bottom).
  const up = wholeRowScrollTop({ scrollTop: at(20), viewHeight: h, lineHeight: lh, base, aTop: at(5), bBottom: at(6), pad: lh / 2 })
  assert.equal(up, at(4))
  // Never above the document's start.
  assert.equal(wholeRowScrollTop({ scrollTop: at(3), viewHeight: h, lineHeight: lh, base, aTop: base, bBottom: at(1), pad: lh }), 0)
  // More padding (a new line about to be typed below) scrolls one row earlier.
  const roomy = wholeRowScrollTop({ scrollTop: 0, viewHeight: h, lineHeight: lh, base, aTop: at(8), bBottom: at(9), pad: lh * 1.5 })
  assert.equal(roomy, at(1))
})

test('a top row counts as cut only when scrolled to part of it', () => {
  assert.equal(isCutTop(0, 0, 39), false)
  assert.equal(isCutTop(4 + 39 * 3, 4, 39), false)
  assert.equal(isCutTop(4 + 39 * 3 + 0.5, 4, 39), false, 'sub-pixel rounding is not a cut')
  assert.equal(isCutTop(4 + 39 * 3 + 20, 4, 39), true)
  assert.equal(isCutTop(2, 4, 39), true, 'above the first row boundary too')
})

test('a fractional logical line moves within that line (a wrapped line is taller)', () => {
  const tops = [0, 4, 43, 121, 160] // line 2 wraps over two rows
  const lineTop = (n: number) => tops[n]
  assert.equal(lineScrollY(0, 4, lineTop), 4)
  assert.equal(lineScrollY(1, 4, lineTop), 43)
  assert.equal(lineScrollY(1.5, 4, lineTop), 43 + 39)
  assert.equal(lineScrollY(3, 4, lineTop), 160, 'the last line has no next one to move towards')
  assert.equal(lineScrollY(9, 4, lineTop), 160, 'past the end: the last line')
})

test('the console scrolls the least that puts a text inside its window', () => {
  assert.equal(consoleScrollDelta(120, 140, 100, 300), 0)
  assert.equal(consoleScrollDelta(310, 330, 100, 300), 36)
  assert.equal(consoleScrollDelta(60, 80, 100, 300), -46)
})

test('a transcript goes back into the console as it was, figures on their own rows', () => {
  const live = new ConsoleBuffer()
  live.write('Riyadh Correlation: 0.98\n', 'out')
  const fig = { src: 'data:image/png;base64,AAAA', width: 320, height: 240, label: 1 }
  live.image(fig)
  live.write('   Month  Avg\n12   Jan  23.5\n', 'out')
  live.write('oops\n', 'err')
  live.catchUp()
  const lines = transcriptLines(live.getSnapshot().lines)
  assert.deepEqual(lines[1], [{ kind: 'image', text: '', image: fig }])
  assert.equal(lines.length, 5)

  // The studio joins lines with "\n" segments and none around a figure (videoMode.ts VideoState.console).
  const isImg = (l: (typeof lines)[number]) => l.length === 1 && l[0].kind === 'image'
  const segments = lines.flatMap((l, i) =>
    (l as { kind: 'out' | 'err' | 'echo' | 'meta' | 'image'; text: string }[]).concat(
      i < lines.length - 1 && !isImg(l) && !isImg(lines[i + 1]) ? [{ kind: 'out', text: '\n' }] : [],
    ),
  )
  const shown = new ConsoleBuffer()
  shown.write('left over from an earlier frame\n')
  replayConsole(shown, segments)
  assert.equal(shown.toText(), live.toText().replace(/\n$/, ''))
  assert.deepEqual(transcriptLines(shown.getSnapshot().lines).map((l) => l.map((g) => g.kind)), [['out'], ['image'], ['out'], ['out'], ['err']])
})

test('a runtime is waited for and read for tests only when it offers that (java-speed), by duck typing', async () => {
  assert.equal(canWarm(null), false)
  assert.equal(canWarm({ load: async () => {} }), false)
  let warmed = 0
  const java = { whenWarm: async () => void warmed++, lastTests: { class: 'CalculatorTest', passed: 4, failed: 0 } }
  assert.equal(canWarm(java), true)
  if (canWarm(java)) await java.whenWarm()
  assert.equal(warmed, 1)
  assert.deepEqual(testsOf(java), java.lastTests)
  assert.equal(testsOf({}), null)
  assert.equal(testsOf({ lastTests: undefined }), null)
  assert.equal(testsOf(null), null)
})
