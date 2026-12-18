import { DeleteAccountPage } from './components/DeleteAccount'
import { nativeBuild, installNativeNavigation } from './mobile'
import { restoreNativeCredentials } from './collab/auth'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { App } from './App'
import { CrashScreen } from './components/CrashScreen'
import { ToastProvider } from './components/ui/Toast'
import { DialogProvider } from './components/ui/DialogProvider'
import { initLocale } from './i18n/locale'
import { installVideo } from './videoMode'
import { watchForStaleBuild } from './ui/staleBuild'
import { installGlobalErrorReporting } from './analytics'

const host = document.getElementById('root')
if (!host) throw new Error('missing #root')

// Before first render, so `<html dir>` is right when the shell paints — resolving it
// inside React would flash one LTR frame first.
initLocale()
// `?video=1` only: window.__warshaVideo, a deterministic driver for teaching videos (src/videoMode.ts).
installVideo()

/** An unwaited promise is invisible on a student's iPad (no devtools) — just a button
 *  that did nothing. Not surfaced to the student (the UI usually already reported the
 *  failure another way); `window.__warshaErrors` just makes it findable for QA. */
declare global {
  interface Window {
    __warshaErrors?: string[]
    /** Installed by the cold-load splash in index.html; called once the shell has
     *  mounted and painted so the splash can finish its cycle and fade out. The
     *  splash deletes it after dismissal, so guard the call. */
    __appReady?: () => void
  }
}
window.__warshaErrors = []
const record = (what: string) => {
  const log = window.__warshaErrors
  if (log && log.length < 100) log.push(what)
}
window.addEventListener('unhandledrejection', (e) => {
  record(`unhandledrejection: ${String((e.reason as Error)?.message ?? e.reason)}`)
})
window.addEventListener('error', (e) => {
  record(`error: ${e.message}`)
})
// Before the first render: a chunk the shell lazy-loads at mount can already be
// one a deploy deleted.
watchForStaleBuild()
// …and the same two, scrubbed and rate-limited, to Umami as an `error` event so a
// failure on a student's device is something we can read, not just count.
installGlobalErrorReporting()

if (nativeBuild) {
  // Local editing also starts when secure storage is temporarily unavailable.
  await Promise.allSettled([restoreNativeCredentials(), installNativeNavigation()])
}

createRoot(host).render(
  <StrictMode>
    <CrashScreen>
      <ToastProvider>
        <DialogProvider>
          {/^\/(?:ar\/|en\/)?delete-account\/?$/.test(location.pathname) ? <DeleteAccountPage /> : <App />}
        </DialogProvider>
      </ToastProvider>
    </CrashScreen>
  </StrictMode>,
)

// The initial mount commits synchronously, so the shell's real content is in the
// DOM by now; two rAFs guarantee the browser has actually painted it before we let
// the cold-load splash (index.html) dismiss itself. Guarded because the splash
// deletes the global after it fades — and it may already have gone on its failsafe.
requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    window.__appReady?.()
  })
})
