import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  Image as ImageIcon,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import {
  FeaturedBadge,
  PublicationBadge,
} from '../../components/admin/AdminStatusBadge'
import DeleteProjectDialog from '../../components/admin/DeleteProjectDialog'
import { siteConfig } from '../../config/siteConfig'
import {
  ADMIN_PROJECTS_NEW_PATH,
  buildAdminProjectEditPath,
} from '../../lib/adminPaths'
import { buildCloudinaryUrl } from '../../lib/cloudinaryMedia'
import { useDocumentMetadata } from '../../lib/seo'
import { fetchSignedCoverThumbnails } from '../../services/adminMediaService'
import {
  ADMIN_PROJECTS_PAGE_SIZE,
  ATOMIC_DELETION_DISABLED_REASON,
  ATOMIC_PROJECT_DELETION_ENABLED,
  PROJECT_SECTORS,
  PROJECT_STATUSES,
  PUBLICATION_STATUSES,
  deleteAdminDraftProject,
  fetchAdminProjects,
  formatAdminDate,
  isAbortError,
} from '../../services/adminProjectsService'

const SORT_OPTIONS = [
  { value: 'updated_desc', label: 'Recently Updated' },
  { value: 'updated_asc', label: 'Oldest Updated' },
  { value: 'sort_asc', label: 'Display Order' },
  { value: 'title_asc', label: 'Title (A–Z)' },
  { value: 'year_desc', label: 'Year (Newest)' },
]

const INITIAL_FILTERS = {
  search: '',
  sector: 'all',
  projectStatus: 'all',
  publicationStatus: 'all',
  featured: 'all',
  sort: 'updated_desc',
}

function ProjectThumbnail({ project, signedSrc = '' }) {
  const thumbSrc = signedSrc || project.coverImage?.thumbnailUrl || project.coverImage?.url
  const isProtectedUnsigned =
    !signedSrc &&
    project.publicationStatus === 'Draft' &&
    project.coverImage?.cloudinaryDeliveryType === 'authenticated'
  if (thumbSrc && !isProtectedUnsigned) {
    return (
      <img
        src={buildCloudinaryUrl(thumbSrc, { width: 240 })}
        alt={project.coverImage?.alt || project.title}
        width={96}
        height={64}
        loading="lazy"
        className="w-20 h-14 sm:w-24 sm:h-16 object-cover border border-ksa-border bg-ksa-black shrink-0"
      />
    )
  }

  return (
    <div
      aria-hidden="true"
      className="w-20 h-14 sm:w-24 sm:h-16 border border-ksa-border bg-ksa-black flex flex-col items-center justify-center gap-1 text-ksa-muted/60 shrink-0"
    >
      <ImageIcon className="w-4 h-4" />
      <span className="font-display text-[9px] uppercase tracking-[0.18em]">No Cover</span>
    </div>
  )
}

export default function AdminProjectsPage() {
  useDocumentMetadata({
    title: `Projects | ${siteConfig.brand.name}`,
    description: 'Studio project management for Koushal Suthar & Associates.',
    robots: 'noindex, nofollow',
  })

  const location = useLocation()
  const navigate = useNavigate()

  const [filters, setFilters] = useState(INITIAL_FILTERS)
  const [searchInput, setSearchInput] = useState('')
  const [page, setPage] = useState(1)

  const [result, setResult] = useState({
    projects: [],
    totalCount: 0,
    page: 1,
    pageSize: ADMIN_PROJECTS_PAGE_SIZE,
    totalPages: 1,
  })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState(() =>
    location.state?.deletedTitle
      ? `Deleted draft project "${location.state.deletedTitle}".`
      : ''
  )
  const [reloadSeq, setReloadSeq] = useState(0)

  const [deleteTarget, setDeleteTarget] = useState(null)
  const [isDeleting, setIsDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [signedCovers, setSignedCovers] = useState({})

  const requestSeqRef = useRef(0)
  const deleteLockRef = useRef(false)

  useEffect(() => {
    const authDraftIds = (result.projects || [])
      .filter(
        (p) =>
          p.publicationStatus === 'Draft' &&
          p.coverImage?.hasAsset &&
          p.coverImage?.cloudinaryPublicId &&
          p.coverImage?.cloudinaryDeliveryType === 'authenticated'
      )
      .map((p) => p.id)

    if (authDraftIds.length === 0) return undefined

    let active = true
    fetchSignedCoverThumbnails(authDraftIds)
      .then((map) => {
        if (active && map) {
          setSignedCovers((prev) => ({ ...prev, ...map }))
        }
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [result.projects])

  useEffect(() => {
    if (location.state?.deletedTitle) {
      navigate(location.pathname, { replace: true, state: null })
    }
  }, [location.pathname, location.state, navigate])

  // Debounce search text cleanly before querying Supabase
  useEffect(() => {
    const timer = setTimeout(() => {
      setFilters((prev) => {
        if (prev.search === searchInput) return prev
        setLoading(true)
        setError('')
        return { ...prev, search: searchInput }
      })
      setPage(1)
    }, 240)
    return () => clearTimeout(timer)
  }, [searchInput])

  const triggerReload = useCallback(() => {
    setLoading(true)
    setError('')
    setReloadSeq((s) => s + 1)
  }, [])

  useEffect(() => {
    const seq = ++requestSeqRef.current
    const controller = new AbortController()

    fetchAdminProjects({
      ...filters,
      page,
      pageSize: ADMIN_PROJECTS_PAGE_SIZE,
      signal: controller.signal,
    })
      .then((response) => {
        if (seq !== requestSeqRef.current) return
        if (response.projects.length === 0 && page > 1 && response.totalPages < page) {
          setPage(Math.max(1, response.totalPages))
          return
        }
        setResult(response)
        setError('')
      })
      .catch((err) => {
        if (seq !== requestSeqRef.current || isAbortError(err)) return
        setError(err instanceof Error ? err.message : 'Unable to load studio projects.')
      })
      .finally(() => {
        if (seq === requestSeqRef.current) {
          setLoading(false)
        }
      })

    return () => {
      controller.abort()
    }
  }, [filters, page, reloadSeq])

  const hasActiveFilters =
    Boolean(filters.search.trim()) ||
    filters.sector !== 'all' ||
    filters.projectStatus !== 'all' ||
    filters.publicationStatus !== 'all' ||
    filters.featured !== 'all' ||
    filters.sort !== 'updated_desc'

  const handleFilterChange = (field, value) => {
    setLoading(true)
    setError('')
    setFilters((prev) => ({ ...prev, [field]: value }))
    setPage(1)
    if (feedback) setFeedback('')
  }

  const handleClearFilters = () => {
    setLoading(true)
    setError('')
    setSearchInput('')
    setFilters(INITIAL_FILTERS)
    setPage(1)
    if (feedback) setFeedback('')
  }

  const openDeleteDialog = (project) => {
    if (!project?.deletionEligibility?.eligible) return
    setDeleteError('')
    setDeleteTarget(project)
  }

  const handleConfirmDelete = async (project) => {
    if (!project || deleteLockRef.current || isDeleting) return
    deleteLockRef.current = true
    setIsDeleting(true)
    setDeleteError('')
    try {
      await deleteAdminDraftProject(project.id)
      const deletedTitle = project.title
      setDeleteTarget(null)
      setFeedback(`Deleted draft project "${deletedTitle}".`)
      if (page > 1 && result.projects.length <= 1) {
        setLoading(true)
        setError('')
        setPage((prev) => Math.max(1, prev - 1))
      } else {
        triggerReload()
      }
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Unable to delete draft project.')
      setReloadSeq((s) => s + 1)
    } finally {
      deleteLockRef.current = false
      setIsDeleting(false)
    }
  }

  return (
    <div className="space-y-8">
      {/* Header */}
      <section className="border-b border-ksa-border pb-6 flex flex-col sm:flex-row sm:items-end sm:justify-between gap-5">
        <div>
          <p className="ksa-eyebrow mb-2.5">Portfolio Catalogue</p>
          <div className="flex flex-wrap items-baseline gap-3">
            <h1 className="font-display text-3xl sm:text-4xl tracking-tight text-ksa-ivory">
              Projects
            </h1>
            {!loading && !error ? (
              <span className="border border-ksa-border bg-ksa-surface px-2.5 py-0.5 font-display text-xs text-ksa-muted">
                {result.totalCount} {result.totalCount === 1 ? 'project' : 'projects'}
              </span>
            ) : null}
          </div>
          <p className="mt-2.5 text-sm text-ksa-muted max-w-2xl leading-relaxed">
            Create new architectural drafts, update project metadata, and review portfolio status.
          </p>
        </div>

        <Link to={ADMIN_PROJECTS_NEW_PATH} className="ksa-btn-primary shrink-0 self-start sm:self-auto">
          <Plus className="w-4 h-4" aria-hidden="true" />
          <span>New Project</span>
        </Link>
      </section>

      {feedback ? (
        <div
          role="status"
          className="border border-ksa-orange/60 bg-ksa-surface px-4 py-3 text-sm text-ksa-ivory flex items-center justify-between gap-3"
        >
          <span>{feedback}</span>
          <button
            type="button"
            onClick={() => setFeedback('')}
            aria-label="Dismiss status notice"
            className="p-1 text-ksa-muted hover:text-ksa-ivory cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {!ATOMIC_PROJECT_DELETION_ENABLED ? (
        <div
          role="note"
          className="border border-ksa-border bg-ksa-surface/80 px-4 py-3 text-xs sm:text-sm text-ksa-muted flex items-start gap-2.5"
        >
          <Lock className="w-4 h-4 text-ksa-orange shrink-0 mt-0.5" aria-hidden="true" />
          <span>{ATOMIC_DELETION_DISABLED_REASON}</span>
        </div>
      ) : null}

      {/* Search & Filter Controls */}
      <section
        aria-label="Project Search and Filters"
        className="border border-ksa-border bg-ksa-surface p-4 sm:p-5 space-y-4"
      >
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-12 gap-3">
          {/* Search */}
          <div className="md:col-span-2 xl:col-span-4 relative">
            <label htmlFor="admin-project-search" className="sr-only">
              Search projects by title, location, or slug
            </label>
            <Search
              className="w-4 h-4 text-ksa-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              id="admin-project-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search title, location, or slug…"
              className="w-full bg-ksa-black border border-ksa-border pl-10 pr-3.5 py-2.5 text-sm text-ksa-ivory placeholder:text-ksa-muted/65 focus:border-ksa-orange focus:outline-none"
            />
          </div>

          {/* Sector Filter */}
          <div className="xl:col-span-2">
            <label htmlFor="filter-sector" className="sr-only">
              Filter by sector
            </label>
            <select
              id="filter-sector"
              value={filters.sector}
              onChange={(event) => handleFilterChange('sector', event.target.value)}
              className="w-full bg-ksa-black border border-ksa-border px-3 py-2.5 text-sm text-ksa-ivory focus:border-ksa-orange focus:outline-none"
            >
              <option value="all">All Sectors</option>
              {PROJECT_SECTORS.map((sector) => (
                <option key={sector} value={sector}>
                  {sector}
                </option>
              ))}
            </select>
          </div>

          {/* Project Status Filter */}
          <div className="xl:col-span-2">
            <label htmlFor="filter-project-status" className="sr-only">
              Filter by project status
            </label>
            <select
              id="filter-project-status"
              value={filters.projectStatus}
              onChange={(event) => handleFilterChange('projectStatus', event.target.value)}
              className="w-full bg-ksa-black border border-ksa-border px-3 py-2.5 text-sm text-ksa-ivory focus:border-ksa-orange focus:outline-none"
            >
              <option value="all">All Stages</option>
              {PROJECT_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {status}
                </option>
              ))}
            </select>
          </div>

          {/* Publication Status Filter */}
          <div className="xl:col-span-2">
            <label htmlFor="filter-publication-status" className="sr-only">
              Filter by publication status
            </label>
            <select
              id="filter-publication-status"
              value={filters.publicationStatus}
              onChange={(event) => handleFilterChange('publicationStatus', event.target.value)}
              className="w-full bg-ksa-black border border-ksa-border px-3 py-2.5 text-sm text-ksa-ivory focus:border-ksa-orange focus:outline-none"
            >
              <option value="all">All Visibility</option>
              {PUBLICATION_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {status}
                </option>
              ))}
            </select>
          </div>

          {/* Featured Filter */}
          <div className="xl:col-span-2">
            <label htmlFor="filter-featured" className="sr-only">
              Filter by featured flag
            </label>
            <select
              id="filter-featured"
              value={filters.featured}
              onChange={(event) => handleFilterChange('featured', event.target.value)}
              className="w-full bg-ksa-black border border-ksa-border px-3 py-2.5 text-sm text-ksa-ivory focus:border-ksa-orange focus:outline-none"
            >
              <option value="all">All Highlights</option>
              <option value="featured">Featured Only</option>
              <option value="standard">Standard Only</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-ksa-border">
          <div className="flex items-center gap-2.5">
            <label
              htmlFor="sort-projects"
              className="font-display text-[11px] uppercase tracking-[0.16em] text-ksa-muted"
            >
              Sort
            </label>
            <select
              id="sort-projects"
              value={filters.sort}
              onChange={(event) => handleFilterChange('sort', event.target.value)}
              className="bg-ksa-black border border-ksa-border px-3 py-1.5 text-xs sm:text-sm text-ksa-ivory focus:border-ksa-orange focus:outline-none"
            >
              {SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          {hasActiveFilters ? (
            <button
              type="button"
              onClick={handleClearFilters}
              className="inline-flex items-center gap-1.5 font-display text-xs uppercase tracking-[0.16em] text-ksa-orange hover:text-ksa-ivory transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Clear Filters</span>
            </button>
          ) : null}
        </div>
      </section>

      {/* Results Area */}
      {loading ? (
        <div
          aria-busy="true"
          aria-label="Loading studio projects"
          className="border border-ksa-border bg-ksa-surface divide-y divide-ksa-border"
        >
          {[1, 2, 3, 4].map((row) => (
            <div key={row} className="p-5 flex items-center justify-between gap-4">
              <div className="flex items-center gap-4">
                <div className="w-24 h-16 bg-ksa-border animate-pulse shrink-0" />
                <div className="space-y-2">
                  <div className="h-4 w-48 bg-ksa-border animate-pulse" />
                  <div className="h-3 w-32 bg-ksa-border animate-pulse" />
                </div>
              </div>
              <div className="h-8 w-20 bg-ksa-border animate-pulse" />
            </div>
          ))}
        </div>
      ) : error ? (
        <div
          role="alert"
          className="border border-ksa-orange/60 bg-ksa-surface p-6 sm:p-8 space-y-4"
        >
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-ksa-orange shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1.5">
              <h2 className="font-display text-lg text-ksa-ivory">Unable to load projects</h2>
              <p className="text-sm text-ksa-muted leading-relaxed">{error}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={triggerReload}
            className="ksa-btn-outline cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      ) : result.projects.length === 0 ? (
        <div className="border border-ksa-border bg-ksa-surface p-8 sm:p-12 text-center space-y-4">
          <FolderOpen className="w-8 h-8 text-ksa-orange mx-auto" aria-hidden="true" />
          <div className="space-y-2 max-w-md mx-auto">
            <h2 className="font-display text-xl text-ksa-ivory">
              {hasActiveFilters ? 'No matching projects found' : 'Your studio portfolio is empty'}
            </h2>
            <p className="text-sm text-ksa-muted leading-relaxed">
              {hasActiveFilters
                ? 'Try adjusting your search keywords or clearing active filters to view all records.'
                : 'Create your first draft project to begin organizing architectural commissions.'}
            </p>
          </div>
          <div className="pt-2">
            {hasActiveFilters ? (
              <button
                type="button"
                onClick={handleClearFilters}
                className="ksa-btn-outline cursor-pointer"
              >
                Clear Filters
              </button>
            ) : (
              <Link to={ADMIN_PROJECTS_NEW_PATH} className="ksa-btn-primary">
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>Create Draft Project</span>
              </Link>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="border border-ksa-border bg-ksa-surface divide-y divide-ksa-border">
            {result.projects.map((project) => {
              const eligible = project.deletionEligibility?.eligible
              const blockedReason = project.deletionEligibility?.reason

              return (
                <article
                  key={project.id}
                  className="p-4 sm:p-5 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4 hover:bg-ksa-black/35 transition-colors"
                >
                  <div className="flex items-start sm:items-center gap-4 min-w-0">
                    <ProjectThumbnail project={project} signedSrc={signedCovers[project.id] || ''} />

                    <div className="min-w-0 space-y-1.5 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          to={buildAdminProjectEditPath(project.id)}
                          className="font-display text-base sm:text-lg text-ksa-ivory hover:text-ksa-orange transition-colors break-words"
                        >
                          {project.title}
                        </Link>
                        <PublicationBadge status={project.publicationStatus} />
                        <FeaturedBadge featured={project.featured} />
                      </div>

                      <dl className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ksa-muted">
                        <div className="flex items-center gap-1.5">
                          <dt className="sr-only">Sector</dt>
                          <dd className="text-ksa-ivory/85">{project.sector}</dd>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <dt className="sr-only">Stage</dt>
                          <dd>{project.projectStatus}</dd>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <dt className="sr-only">Location</dt>
                          <dd>{project.location || 'Location pending'}</dd>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <dt className="sr-only">Year</dt>
                          <dd>{project.year || 'Year pending'}</dd>
                        </div>
                      </dl>
                    </div>
                  </div>

                  <div className="flex flex-col items-stretch sm:items-end gap-2 pt-2 xl:pt-0 border-t xl:border-t-0 border-ksa-border/70 shrink-0">
                    <div className="flex flex-wrap items-center justify-between xl:justify-end gap-3">
                      <span className="text-xs text-ksa-muted">
                        Updated {formatAdminDate(project.updatedAt)}
                      </span>

                      <div className="flex items-center gap-2">
                        <Link
                          to={buildAdminProjectEditPath(project.id)}
                          className="ksa-btn-outline py-2 px-3.5 text-[11px]"
                        >
                          <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Edit</span>
                        </Link>

                        {ATOMIC_PROJECT_DELETION_ENABLED && eligible ? (
                          <button
                            type="button"
                            onClick={() => openDeleteDialog(project)}
                            aria-label={`Delete draft project ${project.title}`}
                            className="inline-flex items-center gap-1.5 px-3 py-2 border border-ksa-border text-ksa-muted hover:border-ksa-orange hover:text-ksa-orange font-display text-[11px] uppercase tracking-[0.16em] transition-colors cursor-pointer"
                          >
                            <span>Delete</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled
                            title={
                              !ATOMIC_PROJECT_DELETION_ENABLED
                                ? ATOMIC_DELETION_DISABLED_REASON
                                : blockedReason
                            }
                            aria-label={`Delete unavailable for ${project.title}: ${
                              !ATOMIC_PROJECT_DELETION_ENABLED
                                ? ATOMIC_DELETION_DISABLED_REASON
                                : blockedReason
                            }`}
                            className="inline-flex items-center gap-1.5 px-3 py-2 border border-ksa-border/50 text-ksa-muted/50 font-display text-[11px] uppercase tracking-[0.16em] cursor-not-allowed select-none"
                          >
                            <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>
                              {ATOMIC_PROJECT_DELETION_ENABLED ? 'Protected' : 'Delete Locked'}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>

                    {ATOMIC_PROJECT_DELETION_ENABLED && !eligible && blockedReason ? (
                      <p className="text-[11px] text-ksa-muted/85 text-left sm:text-right">
                        {blockedReason}
                      </p>
                    ) : null}
                  </div>
                </article>
              )
            })}
          </div>

          {/* Pagination */}
          {result.totalPages > 1 ? (
            <nav
              aria-label="Projects Pagination"
              className="flex items-center justify-between gap-4 border-t border-ksa-border pt-4 text-xs"
            >
              <span className="text-ksa-muted">
                Page {result.page} of {result.totalPages}
              </span>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setLoading(true)
                    setError('')
                    setPage((p) => Math.max(1, p - 1))
                  }}
                  disabled={result.page <= 1}
                  className="ksa-btn-outline py-1.5 px-3 text-[11px] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Previous</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setLoading(true)
                    setError('')
                    setPage((p) => Math.min(result.totalPages, p + 1))
                  }}
                  disabled={result.page >= result.totalPages}
                  className="ksa-btn-outline py-1.5 px-3 text-[11px] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <span>Next</span>
                  <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </nav>
          ) : null}
        </>
      )}

      <DeleteProjectDialog
        project={deleteTarget}
        isOpen={Boolean(deleteTarget)}
        isDeleting={isDeleting}
        error={deleteError}
        onCancel={() => {
          if (!isDeleting) {
            setDeleteTarget(null)
            setDeleteError('')
          }
        }}
        onConfirm={handleConfirmDelete}
      />
    </div>
  )
}
