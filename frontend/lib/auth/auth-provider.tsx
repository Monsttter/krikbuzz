'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { ApiError, apiRequest } from '@/lib/api/client'
import type { PublicUser } from '@/lib/api/types'
import { parsePublicUser, parseSessionUser } from './public-user'

interface AuthValue {
  user: PublicUser | null
  loading: boolean
  sessionUnavailable: boolean
  refreshSession: () => Promise<void>
  login: (email: string, password: string) => Promise<void>
  signup: (email: string, displayName: string, password: string) => Promise<void>
  logout: () => Promise<void>
}
const AuthContext = createContext<AuthValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<PublicUser | null>(null)
  const [loading, setLoading] = useState(true)
  const [sessionUnavailable, setSessionUnavailable] = useState(false)
  const validation = useRef<Promise<void> | null>(null)
  const router = useRouter()

  const validate = useCallback(async () => {
    if (validation.current) return validation.current
    const request = apiRequest<unknown>('/api/auth/me').then((result) => {
      setUser(parseSessionUser(result))
      setSessionUnavailable(false)
    }).catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 401) {
        setUser(null)
        setSessionUnavailable(false)
        return
      }
      setSessionUnavailable(true)
      throw error
    }).finally(() => {
      setLoading(false)
      if (validation.current === request) validation.current = null
    })
    validation.current = request
    return request
  }, [])

  useEffect(() => {
    let active = true
    void validate().catch(() => { if (active) setLoading(false) })
    const timer = setInterval(() => { void validate().catch(() => undefined) }, 60_000)
    return () => { active = false; clearInterval(timer) }
  }, [validate])

  const login = useCallback(async (email: string, password: string) => {
    const result = await apiRequest<{ user: unknown }>('/api/auth/login', undefined, {
      method: 'POST', body: JSON.stringify({ email, password }),
    })
    setUser(parsePublicUser(result.user)); setSessionUnavailable(false); router.refresh()
  }, [router])

  const signup = useCallback(async (email: string, displayName: string, password: string) => {
    const result = await apiRequest<{ user: unknown }>('/api/auth/signup', undefined, {
      method: 'POST', body: JSON.stringify({ email, displayName, password }),
    })
    setUser(parsePublicUser(result.user)); setSessionUnavailable(false); router.refresh()
  }, [router])

  const logout = useCallback(async () => {
    try { await apiRequest('/api/auth/logout', undefined, { method: 'POST' }) }
    finally { setUser(null); setSessionUnavailable(false); router.refresh() }
  }, [router])

  const value = useMemo(() => ({ user, loading, sessionUnavailable, refreshSession: validate, login, signup, logout }), [user, loading, sessionUnavailable, validate, login, signup, logout])
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthValue {
  const value = useContext(AuthContext)
  if (!value) throw new Error('useAuth must be used within AuthProvider')
  return value
}
