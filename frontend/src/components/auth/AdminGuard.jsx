import { useEffect, useRef } from 'react'
import { AlertTriangle, ArrowLeft, Loader2, LogOut, RefreshCw, ShieldAlert } from 'lucide-react'
import { Link, Navigate, Outlet, useLocation } from 'react-router-dom'
import { siteConfig } from '../../config/siteConfig'
import { useAuth } from '../../hooks/useAuth'
import { ADMIN_LOGIN_PATH, resolveSafeAdminRedirect } from '../../lib/adminPaths'

function AdminStatusShell({ children }) {
  return (
    <div className="min-h-screen bg-ksa-black text-ksa-ivory flex flex-col justify-between px-5 py-8 sm:px-8">
      <div className="max-w-xl w-full mx-auto pt-4">
        <Link
          to="/"
          aria-label={`${siteConfig.brand.name} — Home`}
          className="inline-flex items-center focus-visible:outline-2 focus-visible:outline-ksa-orange"
        >
          <img
            src={siteConfig.brand.logoHighResSrc}
            srcSet={`${siteConfig.brand.logoSrc} 480w, ${siteConfig.brand.logoHighResSrc} 960w`}
            sizes="96px"
            alt={siteConfig.brand.logoAlt}
            width={960}
            height={534}
            className="h-10 sm:h-11 w-auto object-contain block select-none"
          />
        </Link>
      </div>

      <main className="max-w-xl w-full mx-auto my-auto py-12">{children}</main>

      <footer className="max-w-xl w-full mx-auto pb-2 border-t border-ksa-border pt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-ksa-muted">
        <span>{siteConfig.brand.name}</span>
        <span>Private Workspace</span>
      </footer>
    </div>
  )
}

export default function AdminGuard({ children }) {
  const location = useLocation()
  const {
    status,
    user,
    denialReason,
    error,
    isLoading,
    isAuthorized,
    isSubmitting,
    signOut,
    revalidate,
  } = useAuth()

  const lastCheckedRouteKeyRef = useRef(null)

  // Silently revalidate against PostgreSQL `is_admin()` on protected route transitions
  // once already authorized, so deactivated/revoked access fails closed cleanly.
  useEffect(() => {
    if (!isAuthorized) {
      lastCheckedRouteKeyRef.current = null
      return
    }
    const routeToken = `${location.pathname}${location.search}:${location.key}`
    if (lastCheckedRouteKeyRef.current === routeToken) return
    lastCheckedRouteKeyRef.current = routeToken
    void revalidate({ silent: true })
  }, [isAuthorized, location.key, location.pathname, location.search, revalidate])

  // Revalidate when returning to an open admin browser tab
  useEffect(() => {
    if (!isAuthorized || typeof document === 'undefined') return undefined

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void revalidate({ silent: true })
      }
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [isAuthorized, revalidate])

  // 1. Fail-closed loading boundary: never flash protected content before verification completes
  if (isLoading) {
    return (
      <AdminStatusShell>
        <div
          role="status"
          aria-live="polite"
          className="border border-ksa-border bg-ksa-surface p-8 sm:p-10"
        >
          <p className="ksa-eyebrow mb-4">Private Workspace</p>
          <div className="flex items-center gap-3 text-ksa-ivory">
            <Loader2 className="w-5 h-5 text-ksa-orange animate-spin shrink-0" aria-hidden="true" />
            <h1 className="font-display text-xl sm:text-2xl tracking-tight">
              Verifying studio access…
            </h1>
          </div>
          <p className="mt-3 text-sm text-ksa-muted leading-relaxed">
            Confirming your authenticated session and active administrator membership.
          </p>
        </div>
      </AdminStatusShell>
    )
  }

  // 2. Unauthenticated visitors redirect to /admin/login with validated internal return path
  if (status === 'unauthenticated') {
    const safeTarget = resolveSafeAdminRedirect(location)
    return <Navigate to={ADMIN_LOGIN_PATH} replace state={{ from: safeTarget }} />
  }

  // 3. Authenticated non-admins & inactive administrators are denied access
  if (status === 'denied') {
    const isInactive = denialReason === 'inactive_admin'

    return (
      <AdminStatusShell>
        <div
          role="alert"
          className="border border-ksa-border bg-ksa-surface p-7 sm:p-10"
        >
          <div className="flex items-center gap-3 mb-4">
            <ShieldAlert className="w-5 h-5 text-ksa-orange shrink-0" aria-hidden="true" />
            <p className="ksa-eyebrow">
              {isInactive ? 'Administrator Account Inactive' : 'Access Denied'}
            </p>
          </div>

          <h1 className="font-display text-2xl sm:text-3xl tracking-tight text-ksa-ivory">
            {isInactive
              ? 'Your studio access is currently inactive.'
              : 'Administrator privileges are required.'}
          </h1>

          <p className="mt-4 text-sm sm:text-base text-ksa-muted leading-relaxed">
            {error ||
              'This authenticated account does not hold an active administrator role for Koushal Suthar & Associates.'}
          </p>

          {user?.email ? (
            <div className="mt-5 border border-ksa-border bg-ksa-black/60 px-4 py-3 text-xs text-ksa-muted">
              Signed in as <span className="text-ksa-ivory font-medium">{user.email}</span>
            </div>
          ) : null}

          <div className="mt-7 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void signOut()}
              disabled={isSubmitting}
              className="ksa-btn-primary cursor-pointer disabled:opacity-60"
            >
              <LogOut className="w-4 h-4" aria-hidden="true" />
              <span>{isSubmitting ? 'Signing Out…' : 'Sign Out'}</span>
            </button>

            <Link to="/" className="ksa-btn-outline">
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              <span>Back to Website</span>
            </Link>
          </div>
        </div>
      </AdminStatusShell>
    )
  }

  // 4. Verification errors fail closed — never grant access on failed RPC/DB checks
  if (status === 'error' || !isAuthorized) {
    return (
      <AdminStatusShell>
        <div
          role="alert"
          className="border border-ksa-border bg-ksa-surface p-7 sm:p-10"
        >
          <div className="flex items-center gap-3 mb-4">
            <AlertTriangle className="w-5 h-5 text-ksa-orange shrink-0" aria-hidden="true" />
            <p className="ksa-eyebrow">Authorization Verification Failed</p>
          </div>

          <h1 className="font-display text-2xl sm:text-3xl tracking-tight text-ksa-ivory">
            Unable to confirm workspace access.
          </h1>

          <p className="mt-4 text-sm sm:text-base text-ksa-muted leading-relaxed">
            {error ||
              'A network or session error prevented administrator verification. Workspace access remains closed until verification succeeds.'}
          </p>

          <div className="mt-7 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void revalidate({ silent: false })}
              className="ksa-btn-primary cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
              <span>Retry Verification</span>
            </button>

            <button
              type="button"
              onClick={() => void signOut()}
              disabled={isSubmitting}
              className="ksa-btn-outline cursor-pointer disabled:opacity-60"
            >
              <LogOut className="w-4 h-4" aria-hidden="true" />
              <span>Sign Out</span>
            </button>

            <Link to="/" className="ksa-btn-outline">
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              <span>Back to Website</span>
            </Link>
          </div>
        </div>
      </AdminStatusShell>
    )
  }

  // 5. Verified active administrator
  return children || <Outlet />
}
