import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Lock, LogOut, Menu, ShieldCheck, X } from 'lucide-react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { siteConfig } from '../../config/siteConfig'
import { useAuth } from '../../hooks/useAuth'
import { useUnsavedChanges } from '../../hooks/useUnsavedChanges'
import { ADMIN_HOME_PATH, ADMIN_LOGIN_PATH, ADMIN_NAVIGATION_ITEMS } from '../../lib/adminPaths'
import { AdminNavigationGuard } from './UnsavedChangesProvider'

function AdminNavList({ onItemSelect }) {
  return (
    <nav aria-label="Workspace Navigation" className="space-y-1.5">
      {ADMIN_NAVIGATION_ITEMS.map((item) => {
        if (item.available && item.path) {
          return (
            <NavLink
              key={item.id}
              to={item.path}
              end={item.path === ADMIN_HOME_PATH}
              onClick={onItemSelect}
              className={({ isActive }) =>
                `flex items-center justify-between gap-3 px-4 py-3 border text-sm transition-colors duration-200 ${
                  isActive
                    ? 'border-ksa-orange bg-ksa-surface text-ksa-ivory'
                    : 'border-transparent text-ksa-muted hover:text-ksa-ivory hover:border-ksa-border'
                }`
              }
            >
              <span className="font-display tracking-wide">{item.label}</span>
              <span className="font-display text-[10px] uppercase tracking-[0.18em] text-ksa-orange whitespace-nowrap shrink-0">
                {item.statusLabel}
              </span>
            </NavLink>
          )
        }

        return (
          <div
            key={item.id}
            aria-disabled="true"
            title={`${item.label} will be enabled in ${item.statusLabel}`}
            className="flex items-center justify-between gap-3 px-4 py-3 border border-transparent text-sm text-ksa-muted/65 select-none cursor-not-allowed"
          >
            <span className="flex items-center gap-2 font-display tracking-wide">
              <Lock className="w-3.5 h-3.5 text-ksa-muted/60 shrink-0" aria-hidden="true" />
              <span>{item.label}</span>
            </span>
            <span className="font-display text-[10px] uppercase tracking-[0.18em] border border-ksa-border px-2 py-0.5 text-ksa-muted whitespace-nowrap shrink-0">
              {item.statusLabel}
            </span>
          </div>
        )
      })}
    </nav>
  )
}

function AdminWorkspaceShell() {
  const navigate = useNavigate()
  const location = useLocation()
  const { adminProfile, user, signOut, isSubmitting } = useAuth()
  const { guardAction } = useUnsavedChanges()
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const mobileToggleRef = useRef(null)

  const identityEmail = adminProfile?.email || user?.email || 'Administrator'
  const roleLabel = adminProfile?.role === 'owner' ? 'Owner' : 'Administrator'

  // Close mobile drawer when actual route transition completes (not when blocked by dirty guard)
  useEffect(() => {
    const raf = requestAnimationFrame(() => setMobileNavOpen(false))
    return () => cancelAnimationFrame(raf)
  }, [location.pathname])

  useEffect(() => {
    if (!mobileNavOpen) return undefined

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        setMobileNavOpen(false)
        mobileToggleRef.current?.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [mobileNavOpen])

  const handleSignOut = () => {
    guardAction(
      async () => {
        setMobileNavOpen(false)
        await signOut()
        navigate(ADMIN_LOGIN_PATH, { replace: true })
      },
      { variant: 'signout' }
    )
  }

  return (
    <div className="min-h-screen bg-ksa-black text-ksa-ivory flex flex-col">
      <a
        href="#admin-main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[60] focus:bg-ksa-orange focus:text-black focus:px-4 focus:py-2 focus:font-display focus:text-xs focus:uppercase focus:tracking-[0.16em]"
      >
        Skip to workspace content
      </a>

      {/* Top Workspace Header */}
      <header className="sticky top-0 z-40 border-b border-ksa-border bg-ksa-black/95 backdrop-blur-sm">
        <div className="px-4 sm:px-6 lg:px-8 h-16 lg:h-[76px] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 sm:gap-4 min-w-0">
            <button
              ref={mobileToggleRef}
              type="button"
              aria-label={mobileNavOpen ? 'Close workspace menu' : 'Open workspace menu'}
              aria-expanded={mobileNavOpen}
              aria-controls="admin-mobile-drawer"
              onClick={() => setMobileNavOpen((prev) => !prev)}
              className="lg:hidden inline-flex items-center justify-center w-10 h-10 border border-ksa-border text-ksa-ivory hover:border-ksa-orange hover:text-ksa-orange transition-colors cursor-pointer shrink-0"
            >
              {mobileNavOpen ? (
                <X className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Menu className="w-4 h-4" aria-hidden="true" />
              )}
            </button>

            <Link
              to={ADMIN_HOME_PATH}
              aria-label={`${siteConfig.brand.name} — Private Workspace`}
              className="inline-flex items-center shrink-0 focus-visible:outline-2 focus-visible:outline-ksa-orange"
            >
              <img
                src={siteConfig.brand.logoHighResSrc}
                srcSet={`${siteConfig.brand.logoSrc} 480w, ${siteConfig.brand.logoHighResSrc} 960w`}
                sizes="88px"
                alt={siteConfig.brand.logoAlt}
                width={960}
                height={534}
                className="h-9 sm:h-10 w-auto object-contain block select-none"
              />
            </Link>

            <div className="hidden sm:flex items-center gap-3 pl-3 border-l border-ksa-border min-w-0">
              <span className="font-display text-[11px] uppercase tracking-[0.22em] text-ksa-orange whitespace-nowrap">
                Private Workspace
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 sm:gap-4 shrink-0">
            <div className="hidden md:flex items-center gap-2.5 border border-ksa-border bg-ksa-surface px-3 py-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-ksa-orange shrink-0" aria-hidden="true" />
              <span className="text-xs text-ksa-ivory truncate max-w-[220px]">{identityEmail}</span>
              <span className="font-display text-[10px] uppercase tracking-[0.16em] text-ksa-orange border-l border-ksa-border pl-2.5">
                {roleLabel}
              </span>
            </div>

            <Link
              to="/"
              className="hidden sm:inline-flex items-center gap-1.5 border border-ksa-border px-3 py-2 font-display text-[11px] uppercase tracking-[0.16em] text-ksa-muted hover:text-ksa-ivory hover:border-ksa-ivory transition-colors"
            >
              <span>Public Site</span>
              <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
            </Link>

            <button
              type="button"
              onClick={handleSignOut}
              disabled={isSubmitting}
              className="inline-flex items-center gap-2 border border-ksa-border bg-ksa-surface px-3 py-2 font-display text-[11px] uppercase tracking-[0.16em] text-ksa-ivory hover:border-ksa-orange hover:text-ksa-orange transition-colors cursor-pointer disabled:opacity-60"
            >
              <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{isSubmitting ? 'Signing Out…' : 'Sign Out'}</span>
            </button>
          </div>
        </div>

        {/* Mobile Drawer Navigation */}
        {mobileNavOpen ? (
          <div
            id="admin-mobile-drawer"
            className="lg:hidden border-t border-ksa-border bg-ksa-black px-4 py-5 space-y-4"
          >
            <div className="border border-ksa-border bg-ksa-surface px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
              <span className="text-ksa-ivory truncate">{identityEmail}</span>
              <span className="font-display text-[10px] uppercase tracking-[0.16em] text-ksa-orange shrink-0">
                {roleLabel}
              </span>
            </div>

            <AdminNavList />

            <div className="pt-2 border-t border-ksa-border">
              <Link
                to="/"
                className="inline-flex items-center gap-1.5 font-display text-xs uppercase tracking-[0.16em] text-ksa-muted hover:text-ksa-ivory"
              >
                <span>Return to Public Website</span>
                <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
              </Link>
            </div>
          </div>
        ) : null}
      </header>

      {/* Main Split Workspace */}
      <div className="flex-1 flex flex-col lg:flex-row">
        <aside
          aria-label="Workspace Sidebar"
          className="hidden lg:flex lg:flex-col lg:justify-between lg:w-64 shrink-0 border-r border-ksa-border bg-ksa-surface/35 p-5"
        >
          <div>
            <p className="font-display text-[11px] uppercase tracking-[0.2em] text-ksa-muted mb-4">
              Studio Modules
            </p>
            <AdminNavList />
          </div>

          <div className="border-t border-ksa-border pt-5 text-xs text-ksa-muted leading-relaxed space-y-1.5">
            <p className="font-display text-[10px] uppercase tracking-[0.18em] text-ksa-orange">
              RLS Enforced
            </p>
            <p>
              Database permissions remain enforced by Supabase PostgreSQL Row Level Security
              policies.
            </p>
          </div>
        </aside>

        <main id="admin-main-content" className="flex-1 min-w-0 px-4 py-8 sm:px-6 lg:px-10 lg:py-10">
          <div className="max-w-5xl mx-auto">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  )
}

export default function AdminLayout() {
  return (
    <AdminNavigationGuard>
      <AdminWorkspaceShell />
    </AdminNavigationGuard>
  )
}
