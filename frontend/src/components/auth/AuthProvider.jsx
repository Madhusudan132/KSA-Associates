import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AuthContext } from '../../hooks/useAuth'
import { isSupabaseConfigured } from '../../lib/supabaseClient'
import {
  getInitialSession,
  isSessionExpired,
  signInWithPassword,
  signOutSafely,
  subscribeToAuthState,
  verifyAdminAccess,
} from '../../services/authService'

const INITIAL_AUTH_STATE = {
  status: 'initializing', // 'initializing' | 'unauthenticated' | 'verifying' | 'authorized' | 'denied' | 'error'
  user: null,
  session: null,
  adminProfile: null,
  denialReason: null,
  error: null,
}

export function AuthProvider({ children }) {
  const configured = isSupabaseConfigured()
  const [authState, setAuthState] = useState(() =>
    configured
      ? INITIAL_AUTH_STATE
      : {
          status: 'unauthenticated',
          user: null,
          session: null,
          adminProfile: null,
          denialReason: 'unconfigured',
          error: null,
        }
  )
  const [isSubmitting, setIsSubmitting] = useState(false)

  const isMountedRef = useRef(true)
  const authSeqRef = useRef(0)
  const statusRef = useRef(authState.status)
  const activeTokenRef = useRef(null)
  const hadActiveSessionRef = useRef(false)
  const explicitSignOutRef = useRef(false)
  const inFlightSignInRef = useRef(false)
  const deferredTimersRef = useRef(new Set())

  useEffect(() => {
    statusRef.current = authState.status
    activeTokenRef.current = authState.session?.access_token ?? null
    hadActiveSessionRef.current = Boolean(authState.session?.user?.id)
  }, [authState.session, authState.status])

  const verifyAndApplySession = useCallback(
    async (nextSession, { expired = false, silent = false } = {}) => {
      const seq = ++authSeqRef.current

      if (!isSupabaseConfigured()) {
        if (!isMountedRef.current) return { ok: false, authorized: false }
        setAuthState({
          status: 'unauthenticated',
          user: null,
          session: null,
          adminProfile: null,
          denialReason: 'unconfigured',
          error: null,
        })
        return { ok: false, authorized: false, reason: 'unconfigured' }
      }

      if (!nextSession?.user?.id || isSessionExpired(nextSession)) {
        const sessionTimedOut = Boolean(expired || (nextSession && isSessionExpired(nextSession)))

        if (nextSession && isSessionExpired(nextSession)) {
          void signOutSafely()
        }

        if (!isMountedRef.current || seq !== authSeqRef.current) {
          return { ok: false, authorized: false, stale: true }
        }

        setAuthState({
          status: 'unauthenticated',
          user: null,
          session: null,
          adminProfile: null,
          denialReason: sessionTimedOut ? 'session_expired' : null,
          error: sessionTimedOut ? 'Your studio session has expired. Please sign in again.' : null,
        })
        return {
          ok: false,
          authorized: false,
          reason: sessionTimedOut ? 'session_expired' : 'unauthenticated',
        }
      }

      const keepCurrentShell =
        silent &&
        statusRef.current === 'authorized' &&
        activeTokenRef.current === nextSession.access_token

      if (!keepCurrentShell && isMountedRef.current) {
        setAuthState({
          status: 'verifying',
          user: nextSession.user,
          session: nextSession,
          adminProfile: null,
          denialReason: null,
          error: null,
        })
      }

      const verification = await verifyAdminAccess(nextSession.user)

      if (!isMountedRef.current || seq !== authSeqRef.current) {
        return { ok: false, authorized: false, stale: true }
      }

      if (verification.authorized) {
        setAuthState({
          status: 'authorized',
          user: nextSession.user,
          session: nextSession,
          adminProfile: verification.membership,
          denialReason: null,
          error: null,
        })
        return { ok: true, authorized: true }
      }

      setAuthState({
        status: verification.reason === 'verification_failed' ? 'error' : 'denied',
        user: nextSession.user,
        session: nextSession,
        adminProfile: null,
        denialReason: verification.reason,
        error: verification.error,
      })

      return {
        ok: false,
        authorized: false,
        reason: verification.reason,
        error: verification.error,
      }
    },
    []
  )

  const revalidate = useCallback(
    async ({ silent = false } = {}) => {
      if (!isSupabaseConfigured()) {
        return { ok: false, authorized: false, reason: 'unconfigured' }
      }

      const initial = await getInitialSession()
      if (!isMountedRef.current) return { ok: false, authorized: false }

      if (initial.error && !initial.expired) {
        authSeqRef.current += 1
        setAuthState({
          status: 'error',
          user: null,
          session: null,
          adminProfile: null,
          denialReason: 'verification_failed',
          error: initial.error,
        })
        return { ok: false, authorized: false, error: initial.error }
      }

      return verifyAndApplySession(initial.session, {
        expired: initial.expired,
        silent,
      })
    },
    [verifyAndApplySession]
  )

  useEffect(() => {
    isMountedRef.current = true
    const timers = deferredTimersRef.current

    if (!configured) {
      return () => {
        isMountedRef.current = false
      }
    }

    const scheduleDeferred = (fn) => {
      const id = setTimeout(() => {
        timers.delete(id)
        if (isMountedRef.current) {
          fn()
        }
      }, 0)
      timers.add(id)
    }

    scheduleDeferred(() => {
      void revalidate({ silent: false })
    })

    const unsubscribe = subscribeToAuthState((event, nextSession) => {
      if (!isMountedRef.current) return

      if (event === 'INITIAL_SESSION') {
        return
      }

      if (event === 'SIGNED_OUT') {
        const wasExplicit = explicitSignOutRef.current
        const hadSession = hadActiveSessionRef.current
        explicitSignOutRef.current = false

        scheduleDeferred(() => {
          void verifyAndApplySession(null, { expired: !wasExplicit && hadSession })
        })
        return
      }

      if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
        if (inFlightSignInRef.current) {
          return
        }

        const incomingToken = nextSession?.access_token ?? null
        if (
          event === 'SIGNED_IN' &&
          incomingToken &&
          incomingToken === activeTokenRef.current &&
          (statusRef.current === 'verifying' || statusRef.current === 'authorized')
        ) {
          return
        }

        scheduleDeferred(() => {
          void verifyAndApplySession(nextSession, {
            silent: event === 'TOKEN_REFRESHED' && statusRef.current === 'authorized',
          })
        })
      }
    })

    return () => {
      isMountedRef.current = false
      unsubscribe()
      timers.forEach((id) => clearTimeout(id))
      timers.clear()
    }
  }, [configured, revalidate, verifyAndApplySession])

  const signIn = useCallback(
    async ({ email, password }) => {
      setIsSubmitting(true)
      inFlightSignInRef.current = true
      const seq = ++authSeqRef.current

      try {
        const result = await signInWithPassword({ email, password })

        if (!isMountedRef.current || seq !== authSeqRef.current) {
          return { ok: false, authorized: false, error: null }
        }

        if (result.error || !result.session) {
          setAuthState((prev) => ({
            ...prev,
            status: 'unauthenticated',
            user: null,
            session: null,
            adminProfile: null,
            denialReason: isSupabaseConfigured() ? null : 'unconfigured',
            error: result.error,
          }))
          return { ok: false, authorized: false, error: result.error }
        }

        return await verifyAndApplySession(result.session, { silent: false })
      } finally {
        inFlightSignInRef.current = false
        if (isMountedRef.current) {
          setIsSubmitting(false)
        }
      }
    },
    [verifyAndApplySession]
  )

  const signOut = useCallback(async () => {
    explicitSignOutRef.current = true
    authSeqRef.current += 1
    setIsSubmitting(true)

    try {
      await signOutSafely()
    } finally {
      if (isMountedRef.current) {
        setAuthState({
          status: 'unauthenticated',
          user: null,
          session: null,
          adminProfile: null,
          denialReason: null,
          error: null,
        })
        setIsSubmitting(false)
      }
    }
  }, [])

  const clearError = useCallback(() => {
    setAuthState((prev) => (prev.error ? { ...prev, error: null } : prev))
  }, [])

  const value = useMemo(
    () => ({
      configured,
      status: authState.status,
      user: authState.user,
      session: authState.session,
      adminProfile: authState.adminProfile,
      denialReason: authState.denialReason,
      error: authState.error,
      isInitializing: authState.status === 'initializing',
      isVerifying: authState.status === 'verifying',
      isLoading: authState.status === 'initializing' || authState.status === 'verifying',
      isSubmitting,
      isAuthenticated: Boolean(authState.user),
      isAuthorized:
        authState.status === 'authorized' &&
        Boolean(authState.adminProfile?.userId) &&
        authState.adminProfile?.isActive === true,
      signIn,
      signOut,
      revalidate,
      clearError,
    }),
    [authState, configured, isSubmitting, revalidate, signIn, signOut, clearError]
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
