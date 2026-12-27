'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ApiError } from '@/lib/api/client'
import { useAuth } from '@/lib/auth/auth-provider'

export function AuthForm({ mode }: { mode: 'login' | 'signup' }) {
  const { login, signup } = useAuth()
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const isSignup = mode === 'signup'

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(null)
    try {
      if (isSignup) await signup(email, displayName, password)
      else await login(email, password)
      router.push('/matches')
    } catch (cause) {
      setError(cause instanceof ApiError
        ? cause.status === 409 ? 'An account with this email already exists.'
          : cause.status === 401 ? 'Email or password is incorrect.'
            : cause.status === 429 ? `Too many attempts. Try again${cause.retryAfter ? ` in ${cause.retryAfter} seconds` : ' later'}.`
              : cause.message
        : 'Authentication is temporarily unavailable.')
    } finally { setBusy(false) }
  }

  return (
    <section className="mx-auto mt-8 w-full max-w-md rounded-2xl border border-border bg-card p-6 md:p-8" aria-labelledby="auth-title">
      <h1 id="auth-title" className="text-2xl font-semibold">{isSignup ? 'Create your account' : 'Welcome back'}</h1>
      <p className="mt-2 text-sm text-muted-foreground">Match browsing is available without signing in.</p>
      <form className="mt-6 flex flex-col gap-4" onSubmit={submit}>
        {isSignup && <label className="flex flex-col gap-1.5 text-sm">Display name<input required minLength={2} maxLength={80} autoComplete="name" value={displayName} onChange={(event) => setDisplayName(event.target.value)} className="rounded-lg border border-border bg-background px-3 py-2.5 outline-none focus-visible:border-primary" /></label>}
        <label className="flex flex-col gap-1.5 text-sm">Email<input required type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} className="rounded-lg border border-border bg-background px-3 py-2.5 outline-none focus-visible:border-primary" /></label>
        <label className="flex flex-col gap-1.5 text-sm">Password<input required type="password" minLength={12} maxLength={1024} autoComplete={isSignup ? 'new-password' : 'current-password'} value={password} onChange={(event) => setPassword(event.target.value)} className="rounded-lg border border-border bg-background px-3 py-2.5 outline-none focus-visible:border-primary" /></label>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <button disabled={busy} className="rounded-lg bg-primary px-4 py-2.5 font-semibold text-primary-foreground disabled:opacity-60">{busy ? 'Please wait…' : isSignup ? 'Create account' : 'Sign in'}</button>
      </form>
      <p className="mt-5 text-sm text-muted-foreground">{isSignup ? 'Already registered?' : 'New to Krikbuzz?'}{' '}<Link className="font-medium text-primary hover:underline" href={isSignup ? '/login' : '/signup'}>{isSignup ? 'Sign in' : 'Create an account'}</Link></p>
    </section>
  )
}
