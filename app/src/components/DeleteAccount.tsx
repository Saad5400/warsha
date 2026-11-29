import { useState } from 'react'
import { createApi, type WarshaApi } from '../collab/api'
import { COPY } from '../copy'
import { Button } from './ui/Button'

/** Also rendered at /delete-account/ for someone who has uninstalled the app. */
export function DeleteAccount({ session, email: knownEmail, onDeleted }: {
  session?: WarshaApi
  email?: string
  onDeleted?(): Promise<void>
}) {
  const [email, setEmail] = useState(knownEmail ?? '')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)

  async function remove() {
    if (busy) return
    setBusy(true)
    setError('')
    // The web deletion page keeps its short-lived login in memory. Opening it
    // never signs the browser's editor into an account or starts a backup.
    let token: string | undefined
    const api = session ?? createApi(undefined, undefined, () => token)
    try {
      if (!api) throw new Error(COPY.authErrorNetwork)
      if (!session) {
        const login = await api.login(email.trim(), password)
        if (!login.ok) throw new Error(login.error === 'invalid' ? COPY.authErrorInvalid : COPY.authErrorNetwork)
        token = login.token
      }
      const result = await api.deleteAccount(password)
      if (result !== 'deleted') throw new Error(result === 'invalid' ? COPY.authErrorInvalid : COPY.authErrorNetwork)
      token = undefined
      setPassword('')
      setDone(true)
      await onDeleted?.()
    } catch (e) {
      setError(e instanceof Error ? e.message : COPY.authErrorNetwork)
    } finally {
      if (token) await api?.logout()
      setBusy(false)
    }
  }

  if (done) return <p role="status">{COPY.accountDeleted}</p>
  const input = 'mt-1 block min-h-touch w-full rounded-sm border border-border-control bg-surface-4 px-3'
  return (
    <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); void remove() }}>
      <p>{COPY.accountDeletionDetails}</p>
      <label>{COPY.authEmailLabel}
        <input className={input} type="email" autoComplete="username" required readOnly={!!knownEmail}
          value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <label>{COPY.authPasswordLabel}
        <input className={input} type="password" autoComplete="current-password" required maxLength={128}
          value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      {error && <p role="alert" className="text-danger">{error}</p>}
      <Button type="submit" variant="danger" disabled={busy}>{busy ? COPY.authWorking : COPY.deleteAccount}</Button>
    </form>
  )
}

export function DeleteAccountPage() {
  return (
    <main className="scroller fixed inset-0 overflow-y-auto bg-surface-1 px-5 py-10 text-text-1">
      <section className="mx-auto grid max-w-md gap-4">
        <a href="/" className="text-accent">Warsha · ورشة</a>
        <h1 className="text-dlg-title font-semibold">{COPY.deleteAccount}</h1>
        <DeleteAccount />
        <a href="/privacy.html" className="text-accent">{COPY.privacyPolicy}</a>
      </section>
    </main>
  )
}
