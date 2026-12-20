import { useState } from 'react'
import { AlertCircle, ArrowLeft, Eye, EyeOff, Loader2, Lock, LogOut, Shield } from 'lucide-react'
import { Link, Navigate, useLocation } from 'react-router-dom'
import { siteConfig } from '../../config/siteConfig'
import { useAuth } from '../../hooks/useAuth'
import { ADMIN_HOME_PATH, resolveSafeAdminRedirect } from '../../lib/adminPaths'
import { useDocumentMetadata } from '../../lib/seo'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export default function AdminLoginPage() {
  useDocumentMetadata({
    title: `Studio Sign In | ${siteConfig.brand.name}`,
    description: 'Private studio administration workspace for Koushal Suthar & Associates.',
    robots: 'noindex, nofollow',
  })

  const location = useLocation()
  const {
    configured,
    status,
    user,
    denialReason,
    error: authError,
    isLoading,
    isAuthorized,
    isSubmitting,
    signIn,
    signOut,
    clearError,
  } = useAuth()

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [fieldErrors, setFieldErrors] = useState({ email: '', password: '' })
  const [submitAttempted, setSubmitAttempted] = useState(false)

  const redirectTarget = resolveSafeAdminRedirect(location.state?.from, ADMIN_HOME_PATH)

  // Already authorized administrators skip the login form and continue to /admin
  if (isAuthorized) {
    return <Navigate to={redirectTarget} replace />
  }

  const validateFields = (nextEmail, nextPassword) => {
    const trimmedEmail = nextEmail.trim()
    const nextErrors = { email: '', password: '' }

    if (!trimmedEmail) {
      nextErrors.email = 'Enter your studio email address.'
    } else if (!EMAIL_PATTERN.test(trimmedEmail)) {
      nextErrors.email = 'Enter a valid email address.'
    }

    if (!nextPassword) {
      nextErrors.password = 'Enter your password.'
    }

    return nextErrors
  }

  const handleEmailChange = (event) => {
    const nextValue = event.target.value
    setEmail(nextValue)
    if (authError) clearError()
    if (submitAttempted) {
      setFieldErrors(validateFields(nextValue, password))
    }
  }

  const handlePasswordChange = (event) => {
    const nextValue = event.target.value
    setPassword(nextValue)
    if (authError) clearError()
    if (submitAttempted) {
      setFieldErrors(validateFields(email, nextValue))
    }
  }

  const handleSubmit = async (event) => {
    event.preventDefault()
    setSubmitAttempted(true)

    const validation = validateFields(email, password)
    setFieldErrors(validation)

    if (validation.email || validation.password) {
      return
    }

    await signIn({ email, password })
  }

  const showSignedInDeniedPanel = status === 'denied' || status === 'error'
  const showSessionExpiredNotice =
    status === 'unauthenticated' && denialReason === 'session_expired' && !authError

  return (
    <div className="min-h-screen bg-ksa-black text-ksa-ivory flex flex-col justify-between px-4 py-6 sm:px-8 sm:py-8">
      {/* Top Bar */}
      <header className="max-w-5xl w-full mx-auto flex items-center justify-between gap-4 border-b border-ksa-border pb-5">
        <Link
          to="/"
          aria-label={`${siteConfig.brand.name} — Return to public website`}
          className="inline-flex items-center shrink-0 focus-visible:outline-2 focus-visible:outline-ksa-orange"
        >
          <img
            src={siteConfig.brand.logoHighResSrc}
            srcSet={`${siteConfig.brand.logoSrc} 480w, ${siteConfig.brand.logoHighResSrc} 960w`}
            sizes="104px"
            alt={siteConfig.brand.logoAlt}
            width={960}
            height={534}
            className="h-10 sm:h-12 w-auto object-contain block select-none"
          />
        </Link>

        <Link
          to="/"
          className="inline-flex items-center gap-2 font-display text-xs uppercase tracking-[0.18em] text-ksa-muted hover:text-ksa-ivory transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Back to Website</span>
        </Link>
      </header>

      {/* Main Centered Editorial Auth Panel */}
      <main className="w-full max-w-[460px] mx-auto my-auto py-10 sm:py-14">
        <section
          aria-labelledby="admin-login-heading"
          className="border border-ksa-border bg-ksa-surface p-6 sm:p-10 transition-opacity duration-300"
        >
          <div className="border-b border-ksa-border pb-6 mb-7">
            <p className="ksa-eyebrow mb-3">Private Workspace</p>
            <h1
              id="admin-login-heading"
              className="font-display text-3xl sm:text-4xl tracking-tight text-ksa-ivory"
            >
              Welcome back.
            </h1>
            <p className="mt-2.5 text-sm text-ksa-muted leading-relaxed">
              Sign in with your authorized Koushal Suthar &amp; Associates credentials.
            </p>
          </div>

          {!configured ? (
            <div
              role="alert"
              className="mb-6 border border-ksa-orange/50 bg-ksa-black/70 p-4 text-sm text-ksa-ivory flex items-start gap-3"
            >
              <AlertCircle className="w-4 h-4 text-ksa-orange shrink-0 mt-0.5" aria-hidden="true" />
              <p className="leading-relaxed text-ksa-muted">
                Supabase authentication environment variables are not configured. Studio sign-in is
                disabled until configuration is provided.
              </p>
            </div>
          ) : null}

          {isLoading ? (
            <div
              role="status"
              aria-live="polite"
              className="py-10 flex flex-col items-center justify-center text-center gap-3"
            >
              <Loader2 className="w-5 h-5 text-ksa-orange animate-spin" aria-hidden="true" />
              <p className="font-display text-xs uppercase tracking-[0.2em] text-ksa-muted">
                Checking studio session…
              </p>
            </div>
          ) : showSignedInDeniedPanel ? (
            <div className="space-y-6">
              <div
                role="alert"
                className="border border-ksa-orange/60 bg-ksa-black/70 p-5 space-y-3"
              >
                <p className="font-display text-xs uppercase tracking-[0.18em] text-ksa-orange">
                  {denialReason === 'inactive_admin'
                    ? 'Account Inactive'
                    : status === 'error'
                      ? 'Verification Error'
                      : 'Access Restricted'}
                </p>
                <p className="text-sm text-ksa-ivory leading-relaxed">
                  {authError ||
                    'Your signed-in account does not have active studio administrator authorization.'}
                </p>
                {user?.email ? (
                  <p className="text-xs text-ksa-muted pt-1 border-t border-ksa-border">
                    Current account: <span className="text-ksa-ivory">{user.email}</span>
                  </p>
                ) : null}
              </div>

              <div className="flex flex-col sm:flex-row gap-3">
                <button
                  type="button"
                  onClick={() => void signOut()}
                  disabled={isSubmitting}
                  className="ksa-btn-primary w-full cursor-pointer disabled:opacity-60"
                >
                  <LogOut className="w-4 h-4" aria-hidden="true" />
                  <span>{isSubmitting ? 'Signing Out…' : 'Sign Out & Switch Account'}</span>
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} noValidate className="space-y-5">
              {showSessionExpiredNotice ? (
                <div
                  role="status"
                  className="border border-ksa-border bg-ksa-black/70 p-4 text-sm text-ksa-ivory flex items-start gap-3"
                >
                  <AlertCircle
                    className="w-4 h-4 text-ksa-orange shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <span>Your studio session expired. Please sign in again to continue.</span>
                </div>
              ) : null}

              {authError ? (
                <div
                  role="alert"
                  aria-live="assertive"
                  className="border border-ksa-orange/70 bg-ksa-black/80 p-4 text-sm text-ksa-ivory flex items-start gap-3"
                >
                  <AlertCircle
                    className="w-4 h-4 text-ksa-orange shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <span>{authError}</span>
                </div>
              ) : null}

              <div>
                <label
                  htmlFor="admin-email"
                  className="block font-display text-xs uppercase tracking-[0.18em] text-ksa-ivory mb-2"
                >
                  Email Address
                </label>
                <input
                  id="admin-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  inputMode="email"
                  spellCheck={false}
                  autoCapitalize="none"
                  value={email}
                  onChange={handleEmailChange}
                  disabled={!configured || isSubmitting}
                  aria-invalid={Boolean(fieldErrors.email)}
                  aria-describedby={fieldErrors.email ? 'admin-email-error' : undefined}
                  placeholder="name@studio.com"
                  className="w-full bg-ksa-black border border-ksa-border px-4 py-3 text-sm text-ksa-ivory placeholder:text-ksa-muted/60 focus:border-ksa-orange focus:outline-none disabled:opacity-50 transition-colors"
                />
                {fieldErrors.email ? (
                  <p
                    id="admin-email-error"
                    role="alert"
                    className="mt-2 text-xs text-ksa-orange font-medium"
                  >
                    {fieldErrors.email}
                  </p>
                ) : null}
              </div>

              <div>
                <label
                  htmlFor="admin-password"
                  className="block font-display text-xs uppercase tracking-[0.18em] text-ksa-ivory mb-2"
                >
                  Password
                </label>
                <div className="relative">
                  <input
                    id="admin-password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={password}
                    onChange={handlePasswordChange}
                    disabled={!configured || isSubmitting}
                    aria-invalid={Boolean(fieldErrors.password)}
                    aria-describedby={fieldErrors.password ? 'admin-password-error' : undefined}
                    placeholder="Enter your password"
                    className="w-full bg-ksa-black border border-ksa-border pl-4 pr-12 py-3 text-sm text-ksa-ivory placeholder:text-ksa-muted/60 focus:border-ksa-orange focus:outline-none disabled:opacity-50 transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    disabled={!configured || isSubmitting}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    aria-pressed={showPassword}
                    className="absolute inset-y-0 right-0 px-3.5 inline-flex items-center justify-center text-ksa-muted hover:text-ksa-ivory focus-visible:text-ksa-orange cursor-pointer disabled:opacity-50"
                  >
                    {showPassword ? (
                      <EyeOff className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <Eye className="w-4 h-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
                {fieldErrors.password ? (
                  <p
                    id="admin-password-error"
                    role="alert"
                    className="mt-2 text-xs text-ksa-orange font-medium"
                  >
                    {fieldErrors.password}
                  </p>
                ) : null}
              </div>

              <div className="pt-2">
                <button
                  type="submit"
                  disabled={!configured || isSubmitting}
                  className="ksa-btn-primary w-full py-3.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                      <span>Signing In…</span>
                    </>
                  ) : (
                    <span>Sign In to Workspace</span>
                  )}
                </button>
              </div>
            </form>
          )}

          <div className="mt-8 pt-6 border-t border-ksa-border flex items-start gap-2.5 text-xs text-ksa-muted leading-relaxed">
            <Lock className="w-3.5 h-3.5 text-ksa-orange shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Authorized personnel only. Public registration is disabled and all administrative
              actions are enforced by database security policies.
            </span>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="max-w-5xl w-full mx-auto border-t border-ksa-border pt-5 flex flex-wrap items-center justify-between gap-3 text-xs text-ksa-muted">
        <span>
          © {siteConfig.brand.copyrightYear} {siteConfig.brand.name}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Shield className="w-3.5 h-3.5 text-ksa-orange" aria-hidden="true" />
          <span>Mumbai Studio Workspace</span>
        </span>
      </footer>
    </div>
  )
}
