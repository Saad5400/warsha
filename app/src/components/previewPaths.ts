/** "a/b/c.md" + "../img/x.png" → "a/img/x.png" (a leading "/" is the project root); null when it
 *  climbs out of the project. How the Markdown preview finds the images and files it links to. */
export function resolveRelative(from: string, rel: string): string | null {
  let clean = rel.split(/[?#]/)[0]
  try {
    clean = decodeURIComponent(clean)
  } catch {
    /* a stray % — use the path as written */
  }
  const parts = clean.startsWith('/') ? [] : from.split('/').slice(0, -1)
  for (const seg of clean.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (!parts.length) return null
      parts.pop()
    } else parts.push(seg)
  }
  return parts.join('/') || null
}
