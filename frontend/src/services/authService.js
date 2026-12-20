/**
 * Studio Administrator Authentication & Verification Service (Phase 11)
 *
 * Security model:
 * - Uses Supabase Auth (`signInWithPassword`) via the singleton client.
 * - Verifies authorization fail-closed against PostgreSQL `public.is_admin()`
 *   and `public.admin_users` (never client-side flags or localStorage).
 * - Never logs credentials, tokens, or raw session objects.
 */

import { isSupabaseConfigured, supabase } from '../lib/supabaseClient'

const SESSION_EXPIRY_LEEWAY_SECONDS = 5

export function isSessionExpired(session) {
  if (!session || typeof session !== 'object') return true
  if (!session.access_token || !session.user?.id) return true
  if (typeof session.expires_at !== 'number') return false

  const nowSeconds = Math.floor(Date.now() / 1000)
  return session.expires_at <= nowSeconds + SESSION_EXPIRY_LEEWAY_SECONDS
}

export function normalizeAuthError(error, context = 'auth') {
  if (!isSupabaseConfigured()) {
    return 'Studio authentication service is not configured for this environment.'
  }

  const rawMessage = typeof error?.message === 'string' ? error.message.trim() : ''
  const lower = rawMessage.toLowerCase()
  const code = typeof error?.code === 'string' ? error.code.toLowerCase() : ''

  if (
    lower.includes('invalid login credentials') ||
    code === 'invalid_credentials' ||
    lower.includes('invalid_credentials')
  ) {
    return 'Invalid email or password. Please verify your studio credentials.'
  }

  if (lower.includes('email not confirmed') || code === 'email_not_confirmed') {
    return 'This account email has not been confirmed for studio access.'
  }

  if (
    error?.status === 429 ||
    code === 'over_request_rate_limit' ||
    lower.includes('too many requests') ||
    lower.includes('rate limit')
  ) {
    return 'Too many authentication attempts. Please wait a moment and try again.'
  }

  if (
    lower.includes('failed to fetch') ||
    lower.includes('network') ||
    lower.includes('fetch') ||
    error?.name === 'AuthRetryableFetchError'
  ) {
    return 'Unable to reach the authentication service. Check your internet connection and retry.'
  }

  if (lower.includes('jwt') || lower.includes('token') || lower.includes('session')) {
    return 'Your authentication session is no longer valid. Please sign in again.'
  }

  if (context === 'verify') {
    return 'Unable to verify administrator privileges right now. Access remains restricted.'
  }

  return 'Authentication failed. Please check your credentials and try again.'
}

export async function signOutSafely() {
  if (!isSupabaseConfigured() || !supabase) {
    return { error: null }
  }

  try {
    const { error } = await supabase.auth.signOut()
    if (error) {
      // Ensure local session storage is still cleared even if global server revocation failed.
      await supabase.auth.signOut({ scope: 'local' }).catch(() => {})
      return { error: normalizeAuthError(error, 'signout') }
    }
    return { error: null }
  } catch (error) {
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {})
    return { error: normalizeAuthError(error, 'signout') }
  }
}

export async function getInitialSession() {
  if (!isSupabaseConfigured() || !supabase) {
    return {
      configured: false,
      session: null,
      user: null,
      expired: false,
      error: null,
    }
  }

  try {
    const { data, error } = await supabase.auth.getSession()
    if (error) {
      return {
        configured: true,
        session: null,
        user: null,
        expired: false,
        error: normalizeAuthError(error, 'session'),
      }
    }

    const session = data?.session ?? null
    if (!session) {
      return {
        configured: true,
        session: null,
        user: null,
        expired: false,
        error: null,
      }
    }

    if (isSessionExpired(session)) {
      await signOutSafely()
      return {
        configured: true,
        session: null,
        user: null,
        expired: true,
        error: 'Your studio session has expired. Please sign in again.',
      }
    }

    return {
      configured: true,
      session,
      user: session.user ?? null,
      expired: false,
      error: null,
    }
  } catch (error) {
    return {
      configured: true,
      session: null,
      user: null,
      expired: false,
      error: normalizeAuthError(error, 'session'),
    }
  }
}

export function subscribeToAuthState(callback) {
  if (!isSupabaseConfigured() || !supabase) {
    return () => {}
  }

  const { data } = supabase.auth.onAuthStateChange((event, session) => {
    callback(event, session ?? null)
  })

  return () => {
    data?.subscription?.unsubscribe()
  }
}

export async function signInWithPassword({ email, password }) {
  if (!isSupabaseConfigured() || !supabase) {
    return {
      session: null,
      user: null,
      error: normalizeAuthError(null, 'signin'),
    }
  }

  const trimmedEmail = typeof email === 'string' ? email.trim() : ''
  const rawPassword = typeof password === 'string' ? password : ''

  if (!trimmedEmail || !rawPassword) {
    return {
      session: null,
      user: null,
      error: 'Please enter both your email address and password.',
    }
  }

  try {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: trimmedEmail,
      password: rawPassword,
    })

    if (error) {
      return {
        session: null,
        user: null,
        error: normalizeAuthError(error, 'signin'),
      }
    }

    const session = data?.session ?? null
    const user = data?.user ?? session?.user ?? null

    if (!session || !user) {
      return {
        session: null,
        user: null,
        error: 'Sign-in did not return an active session. Please try again.',
      }
    }

    return {
      session,
      user,
      error: null,
    }
  } catch (error) {
    return {
      session: null,
      user: null,
      error: normalizeAuthError(error, 'signin'),
    }
  }
}

/**
 * Verifies active studio administrator authorization fail-closed against
 * PostgreSQL `public.is_admin()` and `public.admin_users`.
 */
export async function verifyAdminAccess(user) {
  if (!isSupabaseConfigured() || !supabase) {
    return {
      authorized: false,
      membership: null,
      reason: 'unconfigured',
      error: 'Studio authentication service is not configured.',
    }
  }

  if (!user?.id) {
    return {
      authorized: false,
      membership: null,
      reason: 'unauthenticated',
      error: 'Authentication is required to access the studio workspace.',
    }
  }

  try {
    const [rpcResult, membershipResult] = await Promise.all([
      supabase.rpc('is_admin'),
      supabase
        .from('admin_users')
        .select('user_id, email, role, is_active')
        .eq('user_id', user.id)
        .maybeSingle(),
    ])

    if (rpcResult.error || membershipResult.error) {
      return {
        authorized: false,
        membership: null,
        reason: 'verification_failed',
        error: normalizeAuthError(rpcResult.error || membershipResult.error, 'verify'),
      }
    }

    const membership = membershipResult.data ?? null

    if (!membership || membership.user_id !== user.id) {
      return {
        authorized: false,
        membership: null,
        reason: 'not_admin',
        error: 'This account is signed in, but is not authorized for studio administration.',
      }
    }

    if (membership.is_active !== true) {
      return {
        authorized: false,
        membership: null,
        reason: 'inactive_admin',
        error:
          'This administrator account is currently inactive. Contact the studio owner to restore workspace access.',
      }
    }

    if (rpcResult.data !== true) {
      return {
        authorized: false,
        membership: null,
        reason: 'not_admin',
        error: 'Active administrator verification could not be confirmed.',
      }
    }

    return {
      authorized: true,
      membership: {
        userId: membership.user_id,
        email: membership.email,
        role: membership.role === 'owner' ? 'owner' : 'admin',
        isActive: true,
      },
      reason: null,
      error: null,
    }
  } catch (error) {
    return {
      authorized: false,
      membership: null,
      reason: 'verification_failed',
      error: normalizeAuthError(error, 'verify'),
    }
  }
}
