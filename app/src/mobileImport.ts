import { ZIP_LIMITS } from './zip'

// The OS may open a document before React mounts. Hold that launch until the
// import dialog can preview it; importing never replaces the active project.
let pending: string | null = null
const listeners = new Set<() => void>()

export function receiveZip(url: string) {
  pending = url
  for (const notify of listeners) notify()
}

export function watchIncomingZip(accept: (url: string) => void) {
  const take = () => {
    if (!pending) return
    const url = pending
    pending = null
    accept(url)
  }
  listeners.add(take)
  take()
  return () => { listeners.delete(take) }
}

export async function readIncomingZip(raw: string): Promise<File> {
  const url = new URL(raw)
  const { Capacitor } = await import('@capacitor/core')
  const limit = ZIP_LIMITS.MAX_ARCHIVE_BYTES
  if (Capacitor.getPlatform() === 'android' && url.protocol === 'content:' && url.host !== 'sa.sb.warsha.fileprovider') {
    // DocumentsUI and cloud providers often hand over an opaque document ID.
    // Use provider metadata for the display name, keeping the streaming limit
    // below even when a provider cannot report the size up front.
    const { Filesystem } = await import('@capacitor/filesystem')
    const info = await Filesystem.stat({ path: raw }).catch(() => null)
    if (info && info.size > limit) throw new Error('Maximum archive size: 50 MB')
    const response = await fetch(Capacitor.convertFileSrc(raw))
    const reader = response.body?.getReader()
    if (!response.ok || !reader) throw new Error('File unavailable')
    const chunks: BlobPart[] = []
    let size = 0
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) { await reader.cancel(); throw new Error('Maximum archive size: 50 MB') }
      chunks.push(value as BlobPart)
    }
    const name = info?.name || decodeURIComponent(url.pathname).split('/').pop()
    return new File(chunks, name && /\.zip$/i.test(name) ? name : 'project.zip', { type: 'application/zip' })
  }

  if (Capacitor.getPlatform() === 'ios' && url.protocol === 'file:') {
    // With opening-in-place disabled, Files delivers a copy to Documents/Inbox.
    const name = /\/Documents\/Inbox\/([^/]+\.zip)$/i.exec(decodeURIComponent(url.pathname))?.[1]
    if (name) {
      const { Filesystem, Directory } = await import('@capacitor/filesystem')
      const options = { directory: Directory.Documents, path: 'Inbox/' + name }
      const stat = await Filesystem.stat(options)
      if (stat.size > limit) throw new Error('Maximum archive size: 50 MB')
      const { data } = await Filesystem.readFile(options)
      const bytes = typeof data === 'string' ? Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) : data
      await Filesystem.deleteFile(options)
      return new File([bytes], name, { type: 'application/zip' })
    }
  }
  throw new Error('Unsupported document')
}
