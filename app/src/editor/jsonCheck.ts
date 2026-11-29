/**
 * JSON validation with VS Code's own wording ("Expected comma", "Property keys
 * must be doublequoted", "Trailing comma", "Duplicate object key"…), at the
 * exact character — not JSON.parse's "Unexpected token } in JSON at position
 * 214", whose wording and position differ per browser (Safari gives none).
 *
 * A small hand-written scanner/parser. It recovers from the forgiving mistakes
 * (a comment, a trailing comma, a single-quoted key, a duplicate key) and stops
 * at the first one it cannot get past, so a single missing comma is one red
 * line, not a cascade to the end of the file.
 *
 * `jsonc` is JSON with Comments, the dialect VS Code opens tsconfig.json and
 * .vscode/settings.json in: comments are fine there and a trailing comma is a
 * warning rather than an error.
 */
export interface JsonProblem {
  from: number
  to: number
  message: string
  severity: 'error' | 'warning'
}

class Stop extends Error {}

export function checkJson(text: string, jsonc = false): JsonProblem[] {
  const out: JsonProblem[] = []
  let i = 0
  const n = text.length

  const report = (from: number, to: number, message: string, severity: 'error' | 'warning' = 'error') => {
    if (out.length < 100) out.push({ from, to: Math.max(to, from + 1 > n ? from : from + 1), message, severity })
  }
  const fatal = (from: number, to: number, message: string): never => {
    report(from, to, message)
    throw new Stop()
  }

  const skip = () => {
    for (;;) {
      while (i < n && /\s/.test(text[i])) i++
      if (text[i] === '/' && text[i + 1] === '/') {
        const s = i
        while (i < n && text[i] !== '\n') i++
        if (!jsonc) report(s, i, 'Comments are not permitted in JSON.')
      } else if (text[i] === '/' && text[i + 1] === '*') {
        const s = i
        const end = text.indexOf('*/', i + 2)
        if (end < 0) fatal(s, n, 'Unexpected end of comment.')
        i = end + 2
        if (!jsonc) report(s, i, 'Comments are not permitted in JSON.')
      } else return
    }
  }

  /** Scans a "…" or '…' string starting at i; returns its value. */
  const string = (): string => {
    const s = i
    const q = text[i++]
    let v = ''
    while (i < n) {
      const ch = text[i]
      if (ch === q) {
        i++
        if (q === "'") report(s, i, 'Strings must be doublequoted in JSON.')
        return v
      }
      if (ch === '\n') fatal(s, i, 'Unexpected end of string.')
      if (ch === '\\') {
        const e = text[i + 1]
        if (e === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) report(i, i + 2, 'Invalid unicode sequence in string.')
          v += String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16) || 0)
          i += 6
          continue
        }
        if (!'"\\/bfnrt'.includes(e ?? '') && !(q === "'" && e === "'")) report(i, i + 2, 'Invalid escape character in string.')
        v += e ?? ''
        i += 2
        continue
      }
      if (ch < ' ' && ch !== '\t') report(i, i + 1, 'Invalid characters in string. Control characters must be escaped.')
      v += ch
      i++
    }
    return fatal(s, n, 'Unexpected end of string.')
  }

  const word = () => {
    const s = i
    while (i < n && /[A-Za-z0-9_$+\-.]/.test(text[i])) i++
    return text.slice(s, i)
  }

  const value = (): void => {
    skip()
    const s = i
    const ch = text[i]
    if (i >= n) fatal(Math.max(0, n - 1), n, 'Value expected')
    if (ch === '{') return object()
    if (ch === '[') return array()
    if (ch === '"' || ch === "'") {
      string()
      return
    }
    const w = word()
    if (w === 'true' || w === 'false' || w === 'null') return
    if (/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(w)) return
    if (/^[-+.\d]/.test(w)) return void report(s, i, 'Invalid number format.')
    fatal(s, Math.max(i, s + 1), 'Value expected')
  }

  const object = () => {
    const open = i++
    const keys = new Set<string>()
    skip()
    if (text[i] === '}') return void i++
    for (;;) {
      skip()
      const ks = i
      let key: string
      if (text[i] === '"' || text[i] === "'") {
        const q = text[i]
        key = string()
        if (q === "'") {
          out.pop()
          report(ks, i, 'Property keys must be doublequoted')
        }
      } else if (/[A-Za-z_$]/.test(text[i] ?? '')) {
        key = word()
        report(ks, i, 'Property keys must be doublequoted')
      } else if (text[i] === '}') {
        return fatal(ks, ks + 1, 'Property expected')
      } else {
        return fatal(ks, ks + 1, i >= n ? "Expected '}'" : 'Property expected')
      }
      if (keys.has(key)) report(ks, i, 'Duplicate object key', 'warning')
      keys.add(key)
      skip()
      if (text[i] !== ':') fatal(ks, i, 'Colon expected')
      i++
      value()
      skip()
      if (text[i] === ',') {
        const comma = i++
        skip()
        if (text[i] === '}') {
          report(comma, comma + 1, 'Trailing comma', jsonc ? 'warning' : 'error')
          i++
          return
        }
        continue
      }
      if (text[i] === '}') return void i++
      if (i >= n) fatal(open, open + 1, "Expected '}' — this brace is never closed")
      // The usual case: a missing comma between two properties. Reported, then read on as
      // if it were there, so a problem further down still shows (as VS Code does).
      if (text[i] === '"' || text[i] === "'") {
        report(i, i + 1, 'Expected comma')
        continue
      }
      fatal(i, i + 1, /[A-Za-z_$]/.test(text[i]) ? 'Expected comma' : 'Expected comma or closing brace')
    }
  }

  const array = () => {
    const open = i++
    skip()
    if (text[i] === ']') return void i++
    for (;;) {
      value()
      skip()
      if (text[i] === ',') {
        const comma = i++
        skip()
        if (text[i] === ']') {
          report(comma, comma + 1, 'Trailing comma', jsonc ? 'warning' : 'error')
          i++
          return
        }
        continue
      }
      if (text[i] === ']') return void i++
      if (i >= n) fatal(open, open + 1, "Expected ']' — this bracket is never closed")
      if (/["'{[\d\-]/.test(text[i])) {
        report(i, i + 1, 'Expected comma')
        continue
      }
      fatal(i, i + 1, /[tfn]/.test(text[i]) ? 'Expected comma' : 'Expected comma or closing bracket')
    }
  }

  try {
    skip()
    if (i >= n) return out // An empty file is not worth a red line while it is being written.
    value()
    skip()
    if (i < n) report(i, n, 'End of file expected.')
  } catch (e) {
    if (!(e instanceof Stop)) throw e
  }
  return out
}

/** "Format Document" for JSON: the file's own indent, VS Code's layout. Throws on invalid JSON. */
export function formatJson(text: string, indent: string | number = 2): string {
  const stripped = stripComments(text)
  const formatted = JSON.stringify(JSON.parse(stripped), null, indent)
  return formatted + (text.endsWith('\n') ? '\n' : '')
}

/** Comments and trailing commas out, every other character kept (so positions line up). */
export function stripComments(text: string): string {
  let out = ''
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '"') {
      const s = i++
      while (i < text.length && text[i] !== '"' && text[i] !== '\n') i += text[i] === '\\' ? 2 : 1
      i++
      out += text.slice(s, i)
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') (out += ' '), i++
    } else if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      const stop = end < 0 ? text.length : end + 2
      out += text.slice(i, stop).replace(/[^\n]/g, ' ')
      i = stop
    } else if (ch === ',' && /^\s*[}\]]/.test(text.slice(i + 1, i + 200))) {
      out += ' '
      i++
    } else {
      out += ch
      i++
    }
  }
  return out
}
