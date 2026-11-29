// Only the installed, reviewed native shell calls this module. A small signed manifest
// authorizes a compatible maintenance release. The plugin verifies the archive again.
import { App } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { CapacitorUpdater as updater } from '@capgo/capacitor-updater'
import { shareOrigin } from './mobile'

import { verifyMobileOffer } from './mobileOffer'
let started = false

export async function startMobileUpdates(): Promise<void> {
  if (started) return
  started = true
  await updater.notifyAppReady()
  const { version, build } = await App.getInfo()
  const platform = Capacitor.getPlatform()
  const stateKey = 'warsha.updates.' + platform + '.' + version + '.' + build
  const failed = await updater.getFailedUpdate().catch(() => null)
  if (failed?.bundle?.version) localStorage.setItem(stateKey + '.failed', failed.bundle.version)
  const { revision, contract } = await (await fetch('/mobile-build.json', { cache: 'no-store' })).json()
  const queued = await updater.getNextBundle()
  if (queued?.version && queued.version !== revision && queued.status !== 'error' && !location.hash && location.pathname === '/') {
    // Only a cold launch at Home. An editing session or an incoming invite keeps its bundle.
    await updater.reload()
    return
  }

  let lastCheck = 0
  let busy = false
  async function check() {
    if (busy || Date.now() - lastCheck < 30 * 60_000) return
    busy = true
    lastCheck = Date.now()
    try {
      const path = [version, build, platform + '.json'].map(encodeURIComponent).join('/')
      const response = await fetch(shareOrigin() + '/mobile-updates/' + path, {
        cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(12000),
      })
      if (response.status !== 200) return
      const offer = await verifyMobileOffer(import.meta.env.WARSHA_UPDATE_KEY, await response.json(), platform, version, build, contract)
      if (!offer || offer.revision === revision || localStorage.getItem(stateKey + '.failed') === offer.revision ||
          offer.sequence <= Number(localStorage.getItem(stateKey) ?? 0)) return
      const { bundles } = await updater.list()
      let bundle = bundles.find((b) => b.version === offer.revision && (b.status === 'success' || b.status === 'pending'))
      if (!bundle) {
        const url = 'https://github.com/Saad5400/warsha/releases/download/mobile-web-' + offer.archive + '/warsha-web.zip'
        bundle = await updater.download({ url, version: offer.revision, checksum: offer.checksum, sessionKey: offer.sessionKey })
      }
      await updater.setMultiDelay({ delayConditions: [{ kind: 'kill' }] })
      await updater.next({ id: bundle.id })
      localStorage.setItem(stateKey, String(offer.sequence))
    } catch {
      // Offline, invalid manifest, interrupted download or storage pressure: keep the working editor.
    } finally { busy = false }
  }
  await App.addListener('resume', () => void check())
  void check()
}
