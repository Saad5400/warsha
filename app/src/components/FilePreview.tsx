/**
 * The "Open Preview" face of a Markdown or CSV file — VS Code's Markdown
 * preview, and the table view a CSV extension gives it.
 *
 * Live: it re-renders from the editor's text as it is typed (deferred, so a
 * keystroke never waits on a re-render of a long file). Read-only and
 * sandbox-free by construction: the Markdown is rendered by notebook/markdown.ts,
 * which escapes every character and rebuilds only allowlisted tags, and the CSV
 * is React text nodes.
 */
import { useDeferredValue, useEffect, useMemo, useState, type MouseEvent } from 'react'
import { highlightCode } from '@lezer/highlight'
import type { LanguageSupport } from '@codemirror/language'
import { renderMarkdown, escapeHtml, headingId, slug, type MarkdownOptions } from '../notebook/markdown'
import { MD_PROSE, ensureSyntaxStyles } from './notebook/markdownProse'
import { SafeHtml } from './notebook/OutputView'
import { loadLanguage, syntaxColors, type EditorLang } from '../editor/setup'
import { parseDelimited } from '../editor/csv'
import { imageSourceOf } from '../fileView'
import { COPY } from '../copy'
import { previewKindOf } from './previewKind'
import { resolveRelative } from './previewPaths'


interface Props {
  path: string
  content: string
  /** A project file's text, for images and links the Markdown points at. */
  read(path: string): string | undefined
  onOpenFile(path: string): void
}

export default function FilePreview(props: Props) {
  const kind = previewKindOf(props.path)
  return (
    <section
      // The browser's own menu (Copy, Select all) here, not the code editor's.
      onContextMenu={(e) => e.stopPropagation()}
      aria-label={COPY.mdPreviewTitle(props.path.split('/').pop() ?? props.path)}
      className={
        'file-preview relative min-h-0 min-w-0 flex-1 bg-surface-1 ' +
        (kind === 'markdown' ? 'scroller overflow-auto' : 'flex flex-col overflow-hidden')
      }
    >
      {kind === 'markdown' ? <MarkdownPreview {...props} /> : <CsvPreview content={props.content} delim={kind === 'tsv' ? '\t' : ','} />}
    </section>
  )
}

// ---- Markdown ----------------------------------------------------------------

/** A ```fence's language → the editor grammar that colours it. */
function fenceLang(lang: string): EditorLang | null {
  const l = lang.toLowerCase()
  if (/^(py|python3?|ipython3?)$/.test(l)) return 'python'
  if (l === 'java') return 'java'
  if (/^(cs|csharp|c#)$/.test(l)) return 'csharp'
  if (/^(c|h|cpp|c\+\+)$/.test(l)) return 'c'
  if (/^(html?|xml|svg|vue|svelte)$/.test(l)) return 'html'
  if (l === 'css') return 'css'
  if (/^(js|jsx|mjs|ts|tsx|javascript|typescript)$/.test(l)) return 'javascript'
  if (l === 'json') return 'json'
  if (/^(jsonc|json5)$/.test(l)) return 'jsonc'
  return null
}

const grammars = new Map<EditorLang, LanguageSupport>()

function highlightWith(support: LanguageSupport, code: string): string {
  ensureSyntaxStyles()
  let html = ''
  highlightCode(
    code,
    support.language.parser.parse(code),
    syntaxColors,
    (text, classes) => {
      html += classes ? `<span class="${classes}">${escapeHtml(text)}</span>` : escapeHtml(text)
    },
    () => {
      html += '\n'
    },
  )
  return html
}

function MarkdownPreview({ path, content, read, onOpenFile }: Props) {
  const text = useDeferredValue(content)
  // Bumped when a fence's grammar arrives, so the code block re-renders in colour.
  const [loaded, setLoaded] = useState(0)
  const wanted = useMemo(() => {
    const out = new Set<EditorLang>()
    for (const m of text.matchAll(/^\s*(?:`{3,}|~{3,})\s*([\w+#-]+)/gm)) {
      const l = fenceLang(m[1])
      if (l && !grammars.has(l)) out.add(l)
    }
    return [...out]
  }, [text])
  useEffect(() => {
    let live = true
    for (const l of wanted) {
      void loadLanguage(l).then((s) => {
        grammars.set(l, s)
        if (live) setLoaded((n) => n + 1)
      })
    }
    return () => {
      live = false
    }
  }, [wanted])

  const html = useMemo(() => {
    const opts: MarkdownOptions = {
      highlight: (code, lang) => {
        const l = fenceLang(lang)
        const g = l ? grammars.get(l) : undefined
        return g ? highlightWith(g, code) : null
      },
      relativeImage: (rel) => {
        const target = resolveRelative(path, rel)
        const file = target ? read(target) : undefined
        return target && file !== undefined ? imageSourceOf(target, file) : null
      },
    }
    return renderMarkdown(text, opts)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `loaded` re-runs it once a grammar arrives
  }, [text, path, read, loaded])

  // Links: a heading anchor scrolls the preview; a project file opens in its tab (VS Code's
  // preview does both); a web link is left to open in a new tab as rendered.
  const onClick = (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a')
    const href = a?.getAttribute('href')
    if (!a || !href) return
    if (href.startsWith('#')) {
      e.preventDefault()
      const id = headingId(slug(decodeURIComponent(href.slice(1))))
      const root = e.currentTarget as HTMLElement
      root.querySelector(`[id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      return
    }
    if (/^[a-z][\w+.-]*:|^\/\//i.test(href)) return
    const target = resolveRelative(path, href)
    if (target && read(target) !== undefined) {
      e.preventDefault()
      onOpenFile(target)
    }
  }

  if (!text.trim()) {
    return <p className="px-6 py-8 text-center text-meta leading-normal text-text-3">{COPY.mdPreviewEmpty}</p>
  }
  return (
    <div onClick={onClick} className="mx-auto w-full max-w-[880px] px-6 py-5 desk:px-8">
      <SafeHtml className={MD_PROSE} html={html} />
    </div>
  )
}

// ---- CSV ---------------------------------------------------------------------

/** The editor's Rainbow CSV hues (editor/csv.ts), so a column is the same colour in both views. */
const RAINBOW = ['#9CDCFE', '#CE9178', '#4EC9B0', '#DCDCAA', '#C586C0', '#B5CEA8', '#569CD6', '#D7BA7D', '#4FC1FF']
const ROW_CAP = 2000
const NUMERIC = /^[-+]?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?([eE][-+]?\d+)?%?$/

function numberOf(v: string): number {
  return parseFloat(v.replace(/[,%]/g, ''))
}

function CsvPreview({ content, delim }: { content: string; delim: string }) {
  const text = useDeferredValue(content)
  const rows = useMemo(() => parseDelimited(text, delim).filter((r) => r.length > 1 || r[0] !== ''), [text, delim])
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null)
  const [filter, setFilter] = useState('')

  const header = rows[0] ?? []
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0)
  const numericCols = useMemo(() => {
    const out: boolean[] = []
    for (let c = 0; c < width; c++) {
      let seen = 0
      let ok = true
      for (let r = 1; r < rows.length && r < 500; r++) {
        const v = (rows[r][c] ?? '').trim()
        if (!v) continue
        seen++
        if (!NUMERIC.test(v)) {
          ok = false
          break
        }
      }
      out.push(ok && seen > 0)
    }
    return out
  }, [rows, width])

  const body = useMemo(() => {
    let list = rows.slice(1).map((cells, i) => ({ cells, n: i + 2 }))
    const q = filter.trim().toLowerCase()
    if (q) list = list.filter((r) => r.cells.some((c) => c.toLowerCase().includes(q)))
    if (sort) {
      const { col, dir } = sort
      const num = numericCols[col]
      list = [...list].sort((a, b) => {
        const x = (a.cells[col] ?? '').trim()
        const y = (b.cells[col] ?? '').trim()
        // Blanks sink to the bottom either way, as in a spreadsheet.
        if (!x || !y) return !x && !y ? 0 : !x ? 1 : -1
        return dir * (num ? numberOf(x) - numberOf(y) : x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' }))
      })
    }
    return list
  }, [rows, filter, sort, numericCols])

  if (!rows.length) {
    return <p className="px-6 py-8 text-center text-meta leading-normal text-text-3">{COPY.mdPreviewEmpty}</p>
  }

  const cycle = (col: number) =>
    setSort((s) => (s?.col !== col ? { col, dir: 1 } : s.dir === 1 ? { col, dir: -1 } : null))

  return (
    <>
      <div className="flex flex-none flex-wrap items-center gap-x-4 gap-y-2 border-b border-border-subtle bg-surface-2 px-3 py-2">
        <span className="text-meta text-text-2 tabular-nums">{COPY.csvRows(rows.length - 1, width)}</span>
        <input
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={COPY.csvFilter}
          aria-label={COPY.csvFilter}
          className="ms-auto h-7 w-[min(240px,100%)] rounded-sm border border-border-control bg-surface-1 px-2 text-row text-text-1 placeholder:text-text-3 focus:border-accent focus:outline-none"
        />
      </div>
      <div className="scroller min-h-0 flex-1 overflow-auto">
      <table className="csv-table w-max min-w-full border-collapse font-code text-[13px] leading-[1.5] tabular-nums [direction:ltr]">
        <thead className="sticky top-0 z-[1] bg-surface-2">
          <tr>
            <th className="border-b border-e border-border-subtle px-2 py-1 text-end font-normal text-text-3">#</th>
            {Array.from({ length: width }, (_, c) => (
              <th
                key={c}
                aria-sort={sort?.col === c ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}
                className="border-b border-e border-border-subtle p-0 font-semibold"
              >
                <button
                  type="button"
                  title={COPY.csvSortBy(header[c] || String(c + 1))}
                  onClick={() => cycle(c)}
                  className={'flex w-full items-center gap-1 px-2 py-1 whitespace-nowrap hover:bg-surface-3 ' + (numericCols[c] ? 'justify-end' : 'justify-start')}
                  style={{ color: RAINBOW[c % RAINBOW.length] }}
                >
                  {header[c] ?? ''}
                  <span aria-hidden className="w-3 text-text-3">{sort?.col === c ? (sort.dir === 1 ? '▲' : '▼') : ''}</span>
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.slice(0, ROW_CAP).map(({ cells, n }) => (
            <tr key={n} className="odd:bg-surface-3/30 hover:bg-surface-3/70">
              <td className="border-e border-border-subtle px-2 py-0.5 text-end text-text-3 select-none">{n}</td>
              {Array.from({ length: width }, (_, c) => (
                <td
                  key={c}
                  className={'border-e border-border-subtle px-2 py-0.5 whitespace-pre text-text-1 ' + (numericCols[c] ? 'text-end' : 'text-start')}
                >
                  {cells[c] ?? ''}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {body.length > ROW_CAP ? <p className="px-3 py-2 text-meta text-text-3">{COPY.csvShowingFirst(ROW_CAP, body.length)}</p> : null}
      </div>
    </>
  )
}
