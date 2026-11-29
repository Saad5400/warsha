/** Which files have a preview face (components/FilePreview.tsx) — kept apart so the shell
 *  can ask without loading the preview itself. */
export type PreviewKind = 'markdown' | 'csv' | 'tsv'

export function previewKindOf(path: string | null): PreviewKind | null {
  if (!path) return null
  if (/\.(md|markdown|mdown|mkd)$/i.test(path)) return 'markdown'
  if (/\.csv$/i.test(path)) return 'csv'
  if (/\.tsv$/i.test(path)) return 'tsv'
  return null
}
