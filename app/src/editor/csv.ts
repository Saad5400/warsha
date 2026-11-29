/**
 * CSV/TSV in the editor, the way most VS Code users see it: Rainbow CSV.
 *
 * Every column gets its own colour so a row can be read across without
 * counting commas; hovering a field names its column from the header row; and
 * a row whose field count differs from the header's gets a warning (Rainbow
 * CSV's "CSVLint"), which is the mistake a hand-edited data file actually has.
 *
 * Fields are split per line, honouring "quoted, fields" and "" escapes. A quoted
 * field that runs over a line break is rare in course data and is coloured as if
 * the break ended the row — the text is never changed, only its colour.
 */
import { RangeSetBuilder, type EditorState, type Extension } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, hoverTooltip, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { linter, type Diagnostic } from '@codemirror/lint'

/** Dark+ hues the rest of the editor already uses, ordered so neighbours contrast. */
const RAINBOW = ['#9CDCFE', '#CE9178', '#4EC9B0', '#DCDCAA', '#C586C0', '#B5CEA8', '#569CD6', '#D7BA7D', '#4FC1FF']
const marks = RAINBOW.map((_, i) => Decoration.mark({ class: `cm-csv-${i}` }))

/** A field's [from, to) offsets within its line, quotes included. */
export function splitFields(line: string, delim: string): Array<[number, number]> {
  const out: Array<[number, number]> = []
  let start = 0
  let i = 0
  let quoted = false
  while (i < line.length) {
    const ch = line[i]
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') i++
        else quoted = false
      }
    } else if (ch === '"' && i === start) {
      quoted = true
    } else if (ch === delim) {
      out.push([start, i])
      start = i + 1
    }
    i++
  }
  out.push([start, line.length])
  return out
}

/** A field's text as data: surrounding quotes removed, "" unescaped, trimmed. */
export function fieldValue(raw: string): string {
  const t = raw.trim()
  return t.length >= 2 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1).replace(/""/g, '"') : t
}

/** The whole text as rows of values — what the table preview shows. Unlike the per-line
 *  colouring, this does follow a quoted field across line breaks. */
export function parseDelimited(text: string, delim: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let fieldStart = true
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else quoted = false
      } else field += ch
      continue
    }
    if (ch === '"' && fieldStart) {
      quoted = true
      fieldStart = false
    } else if (ch === delim) {
      row.push(field)
      field = ''
      fieldStart = true
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
      fieldStart = true
    } else {
      field += ch
      fieldStart = false
    }
  }
  if (field !== '' || row.length) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

function build(view: EditorView, delim: string): DecorationSet {
  const b = new RangeSetBuilder<Decoration>()
  for (const { from, to } of view.visibleRanges) {
    let pos = from
    while (pos <= to) {
      const line = view.state.doc.lineAt(pos)
      // A pathological single-line file: colour what is on screen, not 10 MB of it.
      const text = line.length > 20000 ? line.text.slice(0, 20000) : line.text
      splitFields(text, delim).forEach(([a, z], col) => {
        if (z > a) b.add(line.from + a, line.from + z, marks[col % marks.length])
      })
      pos = line.to + 1
    }
  }
  return b.finish()
}

function headerFields(state: EditorState, delim: string): string[] {
  const first = state.doc.line(1).text
  return splitFields(first, delim).map(([a, z]) => fieldValue(first.slice(a, z)))
}

export function csvRainbow(delim: string): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      constructor(view: EditorView) {
        this.decorations = build(view, delim)
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged) this.decorations = build(u.view, delim)
      }
    },
    { decorations: (v) => v.decorations },
  )

  const hover = hoverTooltip((view, pos) => {
    const line = view.state.doc.lineAt(pos)
    const fields = splitFields(line.text, delim)
    const col = fields.findIndex(([a, z]) => pos - line.from >= a && pos - line.from <= z)
    if (col < 0) return null
    const name = headerFields(view.state, delim)[col]
    const [a, z] = fields[col]
    return {
      pos: line.from + a,
      end: line.from + z,
      above: true,
      create() {
        const dom = document.createElement('div')
        dom.className = 'cm-csv-hover'
        const label = document.createElement('strong')
        label.textContent = `Column ${col + 1}`
        dom.append(label)
        if (name && line.number !== 1) dom.append(document.createTextNode(` · ${name}`))
        return { dom }
      },
    }
  })

  const ragged = linter(
    (view) => {
      const doc = view.state.doc
      if (doc.lines < 2) return []
      const want = splitFields(doc.line(1).text, delim).length
      const out: Diagnostic[] = []
      for (let n = 2; n <= doc.lines && out.length < 100; n++) {
        const line = doc.line(n)
        if (!line.text.trim()) continue
        const got = splitFields(line.text, delim).length
        if (got !== want) {
          out.push({
            from: line.from,
            to: line.to,
            severity: 'warning',
            source: 'CSV',
            message: `Row ${n} has ${got} field${got === 1 ? '' : 's'}; the header has ${want}.`,
          })
        }
      }
      return out
    },
    { delay: 500 },
  )

  const theme = EditorView.baseTheme(
    Object.fromEntries([
      ...RAINBOW.map((c, i) => [`.cm-csv-${i}`, { color: c }]),
      ['.cm-csv-hover', { padding: '4px 8px', fontSize: '12px' }],
    ]),
  )

  return [plugin, hover, ragged, theme]
}
