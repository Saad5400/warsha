// Vite removes the native branch (including plugin imports) from browser builds.
export const nativeBuild = import.meta.env?.MODE === 'native'

export function shareOrigin(): string {
  return nativeBuild ? import.meta.env.VITE_WARSHA_PUBLIC_ORIGIN : location.origin
}

export async function shareNative(options: { url?: string; files?: string[]; title?: string }): Promise<void> {
  const { Share } = await import('@capacitor/share')
  try {
    await Share.share(options)
  } catch (error) {
    if (error instanceof Error && error.message === 'Share canceled') {
      throw new DOMException(error.message, 'AbortError')
    }
    throw error
  }
}

export async function exportNativeFile(file: File, action: 'share' | 'save'): Promise<void> {
  const { Directory, Filesystem } = await import('@capacitor/filesystem')
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
  // Receiving Android apps can open the URI after the chooser closes. Keep the
  // file in purgeable cache, with its original display name and a unique parent.
  const name = file.name.replace(/[/\\:\x00-\x1f]/g, '_').replace(/^\.+/, '') || 'warsha-export'
  const path = `exports/${crypto.randomUUID()}/${name}`
  const { uri } = await Filesystem.writeFile({ directory: Directory.Cache, path, data, recursive: true })
  if (action === 'share') {
    await shareNative({ files: [uri], title: name })
    return
  }
  const { registerPlugin } = await import('@capacitor/core')
  const documents = registerPlugin<{ save(opts: { path: string; type: string }): Promise<void> }>('DocumentExport')
  try {
    await documents.save({ path: path.slice('exports/'.length), type: file.type || 'application/octet-stream' })
  } catch (error) {
    if ((error as { code?: string })?.code === 'CANCELED') throw new DOMException('Save canceled', 'AbortError')
    throw error
  } finally {
    await Filesystem.rmdir({ directory: Directory.Cache, path: path.slice(0, path.lastIndexOf('/')), recursive: true }).catch(() => {})
  }
}

export async function installNativeNavigation(): Promise<void> {
  const { App } = await import('@capacitor/app')
  const { Capacitor } = await import('@capacitor/core')
  const openLink = (raw: string) => {
    let url: URL
    try { url = new URL(raw) } catch { return }
    if (url.protocol === 'content:' || url.protocol === 'file:') {
      void import('./mobileImport').then(({ receiveZip }) => receiveZip(raw))
      return
    }
    if (url.origin !== shareOrigin() || url.pathname !== '/' || !/^#(share|room)=/.test(url.hash)) return
    // Existing import/join handlers read the fragment at boot and on hashchange.
    if (location.hash !== url.hash) location.hash = url.hash
  }
  await App.addListener('appStateChange', ({ isActive }) => {
    if (!isActive) window.dispatchEvent(new Event('warsha-background'))
  })
  let received = false
  await App.addListener('appUrlOpen', ({ url }) => { received = true; openLink(url) })
  const launch = await App.getLaunchUrl()
  if (!received && launch) openLink(launch.url)

  if (Capacitor.getPlatform() === 'android') {
    await App.addListener('backButton', ({ canGoBack }) => {
      const overlay = document.querySelector('dialog[open], [role="menu"][data-state="open"], [role="listbox"]')
      const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      const handled = !(document.activeElement ?? document.body).dispatchEvent(escape)
      if (overlay || handled) return
      if (canGoBack) history.back()
      else void App.minimizeApp()
    })
  }
}
