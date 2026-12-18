/**
 * The pure half of video mode (src/videoMode.ts): no DOM, no editor — what a frame of a teaching
 * video should look like is decided here from numbers, so it is pinned by tests/app/videoMode.test.ts.
 */
import type { ConsoleImage, ConsoleLine, LineKind } from './console/buffer'

/** `?video=1` turns video mode on; `&nowarm=1` (with it) marks a picture-taking tab that never runs anything. */
export function videoFlags(search: string): { video: boolean; nowarm: boolean } {
  const q = new URLSearchParams(search)
  const video = q.get('video') === '1'
  return { video, nowarm: video && q.get('nowarm') === '1' }
}

/** One console segment of a video state: text of a kind, or a figure the program drew (plt.show()). */
export type VideoSegment = { kind: LineKind | 'image'; text: string; image?: ConsoleImage }

/** What a console transcript holds, line by line: a figure is a line of its own with one 'image' segment. */
export function transcriptLines(lines: readonly ConsoleLine[]): VideoSegment[][] {
  return lines.map((l) =>
    l.image ? [{ kind: 'image' as const, text: '', image: l.image }] : l.segments.map((g) => ({ kind: g.kind, text: g.text })),
  )
}

/** The part of ConsoleBuffer a replay needs. */
export interface ReplayTarget {
  clear(): void
  write(text: string, kind: LineKind): void
  image(img: ConsoleImage): void
  catchUp(): void
}

/** Puts a transcript into the console as it is, at once (set, not replayed in time): text in order, figures on their own rows. */
export function replayConsole(buffer: ReplayTarget, segments: readonly VideoSegment[]) {
  buffer.clear()
  for (const g of segments) {
    if (g.kind === 'image') {
      if (g.image) buffer.image(g.image)
    } else buffer.write(g.text, g.kind)
  }
  buffer.catchUp()
}

/**
 * Where the editor scrolls so the worked-on range [aTop, bBottom] (px, editor content coordinates) is on screen
 * with `pad` px to spare: the least movement from `scrollTop`, and always on whole rows (rows start at `base`,
 * every `lineHeight` px), so no row is left half under the tab strip. Below first, then above (above wins).
 */
export function wholeRowScrollTop(o: {
  scrollTop: number
  viewHeight: number
  lineHeight: number
  base: number
  aTop: number
  bBottom: number
  pad: number
}): number {
  const { viewHeight: h, lineHeight: lh, base, pad } = o
  let s = o.scrollTop
  if (o.bBottom > s + h - pad) s = base + Math.ceil((o.bBottom - h + pad - base) / lh - 0.01) * lh
  if (o.aTop < s) s = Math.max(0, base + Math.floor((o.aTop - pad - base) / lh + 0.01) * lh)
  return s
}

/** The editor's top row is cut: scrolled to part of a row (more than 1 px either way). */
export function isCutTop(scrollTop: number, base: number, lineHeight: number): boolean {
  const r = (((scrollTop - base) % lineHeight) + lineHeight) % lineHeight
  return r > 1 && lineHeight - r > 1
}

/**
 * The scroll offset that puts the (0-based, fractional) logical line `top` at the top of the editor:
 * `lineTop(n)` is the top of 1-based line n; a fraction moves within that line's own height (a wrapped line is taller).
 */
export function lineScrollY(top: number, lines: number, lineTop: (n: number) => number): number {
  const k = Math.max(0, Math.floor(top))
  const f = top - k
  if (k + 1 > lines) return lineTop(lines)
  return lineTop(k + 1) + (k + 2 <= lines ? (lineTop(k + 2) - lineTop(k + 1)) * f : 0)
}

/** How far the console scrolls so a text spanning [top, bottom] sits inside its window [boxTop, boxBottom] (least movement). */
export function consoleScrollDelta(top: number, bottom: number, boxTop: number, boxBottom: number, pad = 6): number {
  if (bottom > boxBottom - pad) return bottom - boxBottom + pad
  if (top < boxTop + pad) return top - (boxTop + pad)
  return 0
}

/** The runtime a video run may wait on / read tests from (java-speed's JavaRuntime has both; others have neither). */
export interface WarmableRuntime {
  whenWarm?: () => Promise<unknown>
  lastTests?: unknown
}
export const canWarm = (rt: unknown): rt is Required<Pick<WarmableRuntime, 'whenWarm'>> =>
  !!rt && typeof (rt as WarmableRuntime).whenWarm === 'function'
export const testsOf = (rt: unknown): unknown => (rt && 'lastTests' in (rt as object) ? (rt as WarmableRuntime).lastTests ?? null : null)
