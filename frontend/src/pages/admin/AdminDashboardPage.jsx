import { useCallback, useEffect, useState } from 'react'
import {
  AlertCircle,
  ArrowRight,
  FolderOpen,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react'
import { Link } from 'react-router-dom'
import { siteConfig } from '../../config/siteConfig'
import { useAuth } from '../../hooks/useAuth'
import {
  ADMIN_NAVIGATION_ITEMS,
  ADMIN_PROJECTS_NEW_PATH,
  ADMIN_PROJECTS_PATH,
  buildAdminProjectEditPath,
} from '../../lib/adminPaths'
import { useDocumentMetadata } from '../../lib/seo'
import {
  fetchAdminDashboardOverview,
  formatAdminDate,
  isAbortError,
} from '../../services/adminProjectsService'
import {
  FeaturedBadge,
  PublicationBadge,
} from '../../components/admin/AdminStatusBadge'

const STAT_DEFINITIONS = [
  { key: 'total', label: 'Total Projects', accent: true },
  { key: 'published', label: 'Published', accent: false },
  { key: 'drafts', label: 'Drafts', accent: false },
  { key: 'featured', label: 'Featured', accent: false },
  { key: 'residential', label: 'Residential', accent: false },
  { key: 'commercial', label: 'Commercial', accent: false },
]

function DashboardSkeleton() {
  return (
    <div className="space-y-8" aria-busy="true" aria-label="Loading studio overview">
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-px bg-ksa-border border border-ksa-border">
        {STAT_DEFINITIONS.map((item) => (
          <div key={item.key} className="bg-ksa-surface p-5 space-y-3">
            <div className="h-3 w-20 bg-ksa-border animate-pulse" />
            <div className="h-8 w-12 bg-ksa-border animate-pulse" />
          </div>
        ))}
      </div>

      <div className="border border-ksa-border bg-ksa-surface p-6 space-y-4">
        <div className="h-4 w-44 bg-ksa-border animate-pulse" />
        <div className="space-y-3">
          {[1, 2, 3].map((row) => (
            <div key={row} className="h-14 bg-ksa-black/60 border border-ksa-border animate-pulse" />
          ))}
        </div>
      </div>
    </div>
  )
}

export default function AdminDashboardPage() {
  useDocumentMetadata({
    title: `Studio Overview | ${siteConfig.brand.name}`,
    description: 'Private studio overview for Koushal Suthar & Associates.',
    robots: 'noindex, nofollow',
  })

  const { adminProfile, user } = useAuth()
  const [overview, setOverview] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reloadSeq, setReloadSeq] = useState(0)

  const handleRetry = useCallback(() => {
    setLoading(true)
    setError('')
    setReloadSeq((s) => s + 1)
  }, [])

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()

    fetchAdminDashboardOverview({ signal: controller.signal })
      .then((data) => {
        if (cancelled) return
        setOverview(data)
        setError('')
      })
      .catch((err) => {
        if (cancelled || isAbortError(err)) return
        setOverview(null)
        setError(err instanceof Error ? err.message : 'Unable to load studio overview.')
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false)
        }
      })

    return () => {
      cancelled = true
      controller.abort()
    }
  }, [reloadSeq])

  const identityEmail = adminProfile?.email || user?.email || 'Authenticated Administrator'
  const roleLabel = adminProfile?.role === 'owner' ? 'Owner' : 'Administrator'
  const upcomingModules = ADMIN_NAVIGATION_ITEMS.filter((item) => !item.available)

  return (
    <div className="space-y-10">
      {/* Studio Overview Heading & Quick Actions */}
      <section className="border-b border-ksa-border pb-7 flex flex-col md:flex-row md:items-end md:justify-between gap-6">
        <div>
          <p className="ksa-eyebrow mb-3">Private Workspace</p>
          <h1 className="font-display text-3xl sm:text-4xl lg:text-5xl tracking-tight text-ksa-ivory">
            Studio Overview
          </h1>
          <p className="mt-3 max-w-2xl text-sm sm:text-base text-ksa-muted leading-relaxed">
            Manage architectural commissions, draft documentation, and studio portfolio metadata for{' '}
            {siteConfig.brand.name}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <Link to={ADMIN_PROJECTS_NEW_PATH} className="ksa-btn-primary">
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>New Project</span>
          </Link>
          <Link to={ADMIN_PROJECTS_PATH} className="ksa-btn-outline">
            <span>View All Projects</span>
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
          </Link>
        </div>
      </section>

      {/* Live Supabase Metrics & Recent Activity */}
      {loading ? (
        <DashboardSkeleton />
      ) : error ? (
        <section
          role="alert"
          className="border border-ksa-orange/60 bg-ksa-surface p-6 sm:p-8 space-y-4"
        >
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-ksa-orange shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1.5">
              <h2 className="font-display text-lg text-ksa-ivory">
                Unable to load studio overview
              </h2>
              <p className="text-sm text-ksa-muted leading-relaxed">{error}</p>
            </div>
          </div>
          <div>
            <button
              type="button"
              onClick={handleRetry}
              className="ksa-btn-outline cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
              <span>Retry</span>
            </button>
          </div>
        </section>
      ) : (
        <>
          {/* Real Database Statistics */}
          <section aria-labelledby="portfolio-metrics-heading" className="space-y-4">
            <h2
              id="portfolio-metrics-heading"
              className="font-display text-xs uppercase tracking-[0.2em] text-ksa-muted"
            >
              Portfolio Summary
            </h2>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-px bg-ksa-border border border-ksa-border">
              {STAT_DEFINITIONS.map((item) => {
                const value = overview?.stats?.[item.key] ?? 0
                return (
                  <div key={item.key} className="bg-ksa-surface p-5 flex flex-col justify-between gap-3">
                    <span className="font-display text-[11px] uppercase tracking-[0.16em] text-ksa-muted">
                      {item.label}
                    </span>
                    <span
                      className={`font-display text-3xl sm:text-4xl tracking-tight ${
                        item.accent ? 'text-ksa-orange' : 'text-ksa-ivory'
                      }`}
                    >
                      {value}
                    </span>
                  </div>
                )
              })}
            </div>
          </section>

          {/* Recently Updated Projects */}
          <section aria-labelledby="recent-activity-heading" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2
                id="recent-activity-heading"
                className="font-display text-xs uppercase tracking-[0.2em] text-ksa-muted"
              >
                Recently Updated Projects
              </h2>

              {overview?.stats?.total > 0 ? (
                <Link
                  to={ADMIN_PROJECTS_PATH}
                  className="font-display text-xs uppercase tracking-[0.16em] text-ksa-orange hover:text-ksa-ivory transition-colors"
                >
                  Open Project Manager →
                </Link>
              ) : null}
            </div>

            {overview?.recentProjects?.length > 0 ? (
              <div className="border border-ksa-border bg-ksa-surface divide-y divide-ksa-border">
                {overview.recentProjects.map((project) => (
                  <div
                    key={project.id}
                    className="p-4 sm:px-6 sm:py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <Link
                          to={buildAdminProjectEditPath(project.id)}
                          className="font-display text-base sm:text-lg text-ksa-ivory hover:text-ksa-orange transition-colors truncate"
                        >
                          {project.title}
                        </Link>
                        <PublicationBadge status={project.publicationStatus} />
                        <FeaturedBadge featured={project.featured} />
                      </div>
                      <p className="text-xs text-ksa-muted flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span>{project.sector}</span>
                        <span>·</span>
                        <span>{project.projectStatus}</span>
                        {project.location ? (
                          <>
                            <span>·</span>
                            <span>{project.location}</span>
                          </>
                        ) : null}
                        {project.year ? (
                          <>
                            <span>·</span>
                            <span>{project.year}</span>
                          </>
                        ) : null}
                      </p>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0">
                      <span className="text-xs text-ksa-muted">
                        Updated {formatAdminDate(project.updatedAt)}
                      </span>
                      <Link
                        to={buildAdminProjectEditPath(project.id)}
                        className="ksa-btn-outline py-1.5 px-3.5 text-[11px]"
                      >
                        Edit
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="border border-ksa-border bg-ksa-surface p-8 sm:p-10 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-6">
                <div className="space-y-2 max-w-xl">
                  <div className="flex items-center gap-2.5 text-ksa-ivory">
                    <FolderOpen className="w-5 h-5 text-ksa-orange shrink-0" aria-hidden="true" />
                    <h3 className="font-display text-lg sm:text-xl">No studio projects yet</h3>
                  </div>
                  <p className="text-sm text-ksa-muted leading-relaxed">
                    Start by creating a draft project record with architectural metadata,
                    services, and spatial details. Newly created records remain Draft until
                    publishing tools are enabled.
                  </p>
                </div>

                <Link to={ADMIN_PROJECTS_NEW_PATH} className="ksa-btn-primary shrink-0">
                  <Plus className="w-4 h-4" aria-hidden="true" />
                  <span>Create First Draft</span>
                </Link>
              </div>
            )}
          </section>
        </>
      )}

      {/* Upcoming Modules Notice */}
      <section aria-labelledby="upcoming-modules-heading" className="space-y-4">
        <h2
          id="upcoming-modules-heading"
          className="font-display text-xs uppercase tracking-[0.2em] text-ksa-muted"
        >
          Scheduled Studio Capabilities
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {upcomingModules.map((module) => (
            <div
              key={module.id}
              className="border border-ksa-border bg-ksa-surface/45 p-5 space-y-2"
            >
              <div className="flex items-center justify-between gap-3">
                <span className="font-display text-sm text-ksa-ivory flex items-center gap-2">
                  <Lock className="w-3.5 h-3.5 text-ksa-muted shrink-0" aria-hidden="true" />
                  <span>{module.label}</span>
                </span>
                <span className="font-display text-[10px] uppercase tracking-[0.16em] border border-ksa-border px-2 py-0.5 text-ksa-orange whitespace-nowrap">
                  {module.statusLabel}
                </span>
              </div>
              <p className="text-xs text-ksa-muted leading-relaxed">{module.description}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Compact Account & Session Strip */}
      <section
        aria-label="Account Session Information"
        className="border-t border-ksa-border pt-6 flex flex-wrap items-center justify-between gap-4 text-xs text-ksa-muted"
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="inline-flex items-center gap-2 text-ksa-ivory">
            <ShieldCheck className="w-4 h-4 text-ksa-orange shrink-0" aria-hidden="true" />
            <span>{identityEmail}</span>
          </span>
          <span className="border border-ksa-border px-2 py-0.5 font-display text-[10px] uppercase tracking-[0.16em] text-ksa-orange">
            {roleLabel}
          </span>
          <span>Active session verified</span>
        </div>

        <span>Database security policies active</span>
      </section>
    </div>
  )
}
