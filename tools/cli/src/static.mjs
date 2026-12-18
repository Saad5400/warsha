// @ts-check
/**
 * Serves a Warsha build the way production nginx does (app/deploy/nginx.conf): cross-origin isolation
 * headers on every response, HTTP Range (CheerpJ reads ecj.jar in ranges, and a 200 to a Range request
 * kills Java), the SPA fallback to index.html, and immutable /assets/.
 */
import { createReadStream, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize, sep } from 'node:path'

const TYPES = /** @type {Record<string, string>} */ ({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.jar': 'application/java-archive',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
  '.map': 'application/json',
  '.dll': 'application/octet-stream',
  '.dat': 'application/octet-stream',
  '.pdb': 'application/octet-stream',
  '.blat': 'application/octet-stream',
  '.zip': 'application/zip',
  '.data': 'application/octet-stream',
})

/**
 * Parses a single-range `Range: bytes=…` header against a file of `size` bytes.
 * @param {string | undefined} header
 * @param {number} size
 * @returns {null | 'unsatisfiable' | { start: number, end: number }}
 */
export function parseRange(header, size) {
  if (!header) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (m[1] === '' && m[2] === '')) return null
  let start, end
  if (m[1] === '') {
    start = Math.max(0, size - Number(m[2]))
    end = size - 1
  } else {
    start = Number(m[1])
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
  }
  if (start >= size || start > end) return 'unsatisfiable'
  return { start, end }
}

/**
 * @param {string} root  the build directory (index.html at its top)
 * @returns {import('node:http').Server}
 */
export function createStaticServer(root) {
  return createServer((req, res) => {
    const headers = /** @type {Record<string, string>} */ ({
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'X-Content-Type-Options': 'nosniff',
    })
    let path
    try {
      path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)
    } catch {
      res.writeHead(400, headers).end()
      return
    }
    const rel = normalize(path).replace(/^([/\\])+/, '')
    if (rel.split(sep).includes('..')) {
      res.writeHead(403, headers).end()
      return
    }
    let file = join(root, rel)
    let st = stat(file)
    if (st?.isDirectory()) st = stat((file = join(file, 'index.html')))
    if (!st) {
      // A path with an extension is a file that is missing; any other is a route of the app.
      if (/\.[A-Za-z0-9]+$/.test(rel)) {
        res.writeHead(404, headers).end()
        return
      }
      st = stat((file = join(root, 'index.html')))
      if (!st) {
        res.writeHead(404, headers).end()
        return
      }
    }
    headers['Content-Type'] = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream'
    headers['Cache-Control'] = rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'
    headers['Accept-Ranges'] = 'bytes'
    headers['Last-Modified'] = st.mtime.toUTCString()
    const range = parseRange(req.headers.range, st.size)
    if (range === 'unsatisfiable') {
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${st.size}` }).end()
      return
    }
    if (range) {
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${range.start}-${range.end}/${st.size}`, 'Content-Length': String(range.end - range.start + 1) })
      if (req.method === 'HEAD') return void res.end()
      createReadStream(file, range).pipe(res)
      return
    }
    res.writeHead(200, { ...headers, 'Content-Length': String(st.size) })
    if (req.method === 'HEAD') return void res.end()
    createReadStream(file).pipe(res)
  })
}

/** @param {string} p */
function stat(p) {
  try {
    return statSync(p)
  } catch {
    return null
  }
}
