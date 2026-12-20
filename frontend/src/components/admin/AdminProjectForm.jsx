import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Image as ImageIcon,
  Loader2,
  Lock,
  RotateCcw,
  Save,
} from 'lucide-react'
import { useUnsavedChanges } from '../../hooks/useUnsavedChanges'
import { ADMIN_PROJECTS_PATH } from '../../lib/adminPaths'
import { buildCloudinaryUrl } from '../../lib/cloudinaryMedia'
import {
  ADMIN_SERVICE_OPTIONS,
  PROJECT_SECTORS,
  PROJECT_STATUSES,
  formatAdminDate,
  slugifyProjectTitle,
  validateAdminProjectInput,
} from '../../services/adminProjectsService'
import { PublicationBadge } from './AdminStatusBadge'

function buildFormState(project = null) {
  return {
    title: project?.title || '',
    slug: project?.slug || '',
    shortDescription: project?.shortDescription || '',
    description: project?.description || '',
    sector: project?.sector || 'Residential',
    services: Array.isArray(project?.services) ? [...project.services] : [],
    projectStatus: project?.projectStatus || 'Concept',
    location: project?.location || '',
    year: project?.year || '',
    featured: Boolean(project?.featured),
    sortOrder: String(project?.sortOrder ?? 100),
  }
}

function serializeForDirtyCheck(state) {
  return JSON.stringify({
    title: state.title.trim(),
    slug: state.slug.trim().toLowerCase(),
    shortDescription: state.shortDescription.trim(),
    description: state.description.trim(),
    sector: state.sector,
    services: [...state.services].sort(),
    projectStatus: state.projectStatus,
    location: state.location.trim(),
    year: state.year.trim(),
    featured: Boolean(state.featured),
    sortOrder: String(state.sortOrder).trim(),
  })
}

export default function AdminProjectForm({
  mode = 'create', // 'create' | 'edit'
  initialProject = null,
  initialSuccessMessage = '',
  onSubmit,
  onNavigateAway,
}) {
  const isEdit = mode === 'edit'
  const { setFormDirty, clearDirtyState } = useUnsavedChanges()

  const [formState, setFormState] = useState(() => buildFormState(initialProject))
  const [baselineSnapshot, setBaselineSnapshot] = useState(() =>
    serializeForDirtyCheck(buildFormState(initialProject))
  )
  const [slugManuallyEdited, setSlugManuallyEdited] = useState(isEdit)
  const [fieldErrors, setFieldErrors] = useState({})
  const [submitAttempted, setSubmitAttempted] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [successMessage, setSuccessMessage] = useState(initialSuccessMessage)
  const [isSubmitting, setIsSubmitting] = useState(false)

  const submitLockRef = useRef(false)

  const isDirty = useMemo(
    () => serializeForDirtyCheck(formState) !== baselineSnapshot,
    [baselineSnapshot, formState]
  )

  useEffect(() => {
    setFormDirty(isDirty)
  }, [isDirty, setFormDirty])

  useEffect(() => {
    return () => {
      clearDirtyState()
    }
  }, [clearDirtyState])

  const updateFormField = (field, value) => {
    setFormState((prev) => {
      const next = { ...prev, [field]: value }
      if (field === 'title' && !isEdit && !slugManuallyEdited) {
        next.slug = slugifyProjectTitle(value)
      }
      if (submitAttempted) {
        const validation = validateAdminProjectInput(next)
        setFieldErrors(validation.errors)
      }
      return next
    })

    if (submitError) setSubmitError('')
    if (successMessage) setSuccessMessage('')
  }

  const handleSlugChange = (event) => {
    setSlugManuallyEdited(true)
    const raw = event.target.value.toLowerCase().replace(/\s+/g, '-')
    updateFormField('slug', raw)
  }

  const handleRegenerateSlug = () => {
    setSlugManuallyEdited(false)
    const generated = slugifyProjectTitle(formState.title)
    setFormState((prev) => {
      const next = { ...prev, slug: generated }
      if (submitAttempted) {
        const validation = validateAdminProjectInput(next)
        setFieldErrors(validation.errors)
      }
      return next
    })
    if (submitError) setSubmitError('')
    if (successMessage) setSuccessMessage('')
  }

  const handleServiceToggle = (slug) => {
    setFormState((prev) => {
      const exists = prev.services.includes(slug)
      const nextServices = exists
        ? prev.services.filter((item) => item !== slug)
        : [...prev.services, slug]
      return { ...prev, services: nextServices }
    })
    if (submitError) setSubmitError('')
    if (successMessage) setSuccessMessage('')
  }

  // Trigger route transition directly; UnsavedChangesProvider intercepts all push/replace calls when dirty
  const handleLeaveToProjects = () => {
    if (isSubmitting) return
    onNavigateAway(ADMIN_PROJECTS_PATH)
  }

  const handleSubmit = async (event) => {
    event.preventDefault()
    if (submitLockRef.current || isSubmitting) return

    setSubmitAttempted(true)
    setSubmitError('')
    setSuccessMessage('')

    const validation = validateAdminProjectInput(formState)
    setFieldErrors(validation.errors)

    if (!validation.valid) {
      setSubmitError('Please fix the highlighted fields before saving.')
      return
    }

    submitLockRef.current = true
    setIsSubmitting(true)

    try {
      const savedProject = await onSubmit(formState)
      if (isEdit && savedProject) {
        const synced = buildFormState(savedProject)
        setFormState(synced)
        setBaselineSnapshot(serializeForDirtyCheck(synced))
        clearDirtyState()
        setFieldErrors({})
        setSubmitAttempted(false)
        setSuccessMessage('Project changes saved.')
      }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to save project.')
    } finally {
      submitLockRef.current = false
      setIsSubmitting(false)
    }
  }

  const isPublishedProject = isEdit && initialProject?.publicationStatus === 'Published'
  const slugChangedOnPublished =
    isPublishedProject &&
    formState.slug.trim().toLowerCase() !== (initialProject?.slug || '').trim().toLowerCase()

  const coverUrl = initialProject?.coverImage?.thumbnailUrl || initialProject?.coverImage?.url
  const attachedMediaCount = initialProject?.media?.length ?? initialProject?.mediaCount ?? 0

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-8">
      {/* Top Action Header */}
      <div className="border-b border-ksa-border pb-6 flex flex-col sm:flex-row sm:items-end sm:justify-between gap-5">
        <div className="space-y-2.5 min-w-0">
          <button
            type="button"
            onClick={handleLeaveToProjects}
            className="inline-flex items-center gap-2 font-display text-xs uppercase tracking-[0.18em] text-ksa-muted hover:text-ksa-ivory transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Back to Projects</span>
          </button>

          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-display text-3xl sm:text-4xl tracking-tight text-ksa-ivory break-words">
              {isEdit ? initialProject?.title || 'Edit Project' : 'New Draft Project'}
            </h1>
            <PublicationBadge status={isEdit ? initialProject?.publicationStatus : 'Draft'} />
          </div>

          {isEdit && initialProject?.updatedAt ? (
            <p className="text-xs text-ksa-muted">
              Last updated {formatAdminDate(initialProject.updatedAt)}
            </p>
          ) : (
            <p className="text-xs sm:text-sm text-ksa-muted">
              New projects are created as Draft and remain private until published.
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={handleLeaveToProjects}
            disabled={isSubmitting}
            className="ksa-btn-outline cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>

          <button
            type="submit"
            disabled={isSubmitting}
            className="ksa-btn-primary cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                <span>{isEdit ? 'Saving…' : 'Creating Draft…'}</span>
              </>
            ) : (
              <>
                <Save className="w-4 h-4" aria-hidden="true" />
                <span>{isEdit ? 'Save Changes' : 'Save Draft'}</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Confirmed Success & Recoverable Error Banners */}
      {successMessage ? (
        <div
          role="status"
          aria-live="polite"
          className="border border-ksa-orange/60 bg-ksa-surface px-4 py-3.5 text-sm text-ksa-ivory flex items-center gap-3"
        >
          <CheckCircle2 className="w-4 h-4 text-ksa-orange shrink-0" aria-hidden="true" />
          <span>{successMessage}</span>
        </div>
      ) : null}

      {submitError ? (
        <div
          role="alert"
          aria-live="assertive"
          className="border border-ksa-orange/80 bg-ksa-black/80 px-4 py-3.5 text-sm text-ksa-ivory flex items-start gap-3"
        >
          <AlertCircle className="w-4 h-4 text-ksa-orange shrink-0 mt-0.5" aria-hidden="true" />
          <span>{submitError}</span>
        </div>
      ) : null}

      {/* Section 1: Basic Information */}
      <section
        aria-labelledby="section-basic-info"
        className="border border-ksa-border bg-ksa-surface p-5 sm:p-8 space-y-6"
      >
        <div className="border-b border-ksa-border pb-4">
          <p className="ksa-eyebrow mb-1.5">01</p>
          <h2 id="section-basic-info" className="font-display text-xl text-ksa-ivory">
            Basic Information
          </h2>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div>
            <label
              htmlFor="project-title"
              className="block font-display text-xs uppercase tracking-[0.18em] text-ksa-ivory mb-2"
            >
              Project Title <span className="text-ksa-orange">*</span>
            </label>
            <input
              id="project-title"
              name="title"
              type="text"
              maxLength={180}
              value={formState.title}
              onChange={(event) => updateFormField('title', event.target.value)}
              disabled={isSubmitting}
              aria-invalid={Boolean(fieldErrors.title)}
              aria-describedby={fieldErrors.title ? 'project-title-error' : undefined}
              placeholder="e.g. Verandah House"
              className="w-full bg-ksa-black border border-ksa-border px-4 py-3 text-sm text-ksa-ivory placeholder:text-ksa-muted/60 focus:border-ksa-orange focus:outline-none disabled:opacity-50"
            />
            {fieldErrors.title ? (
              <p id="project-title-error" role="alert" className="mt-2 text-xs text-ksa-orange">
                {fieldErrors.title}
              </p>
            ) : null}
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <label
                htmlFor="project-slug"
                className="block font-display text-xs uppercase tracking-[0.18em] text-ksa-ivory"
              >
                URL Slug <span className="text-ksa-orange">*</span>
              </label>

              {!isEdit ? (
                <button
                  type="button"
                  onClick={handleRegenerateSlug}
                  disabled={isSubmitting || !formState.title.trim()}
                  className="inline-flex items-center gap-1 font-display text-[10px] uppercase tracking-[0.16em] text-ksa-muted hover:text-ksa-orange cursor-pointer disabled:opacity-40"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  <span>Sync from title</span>
                </button>
              ) : null}
            </div>

            <input
              id="project-slug"
              name="slug"
              type="text"
              spellCheck={false}
              autoCapitalize="none"
              value={formState.slug}
              onChange={handleSlugChange}
              disabled={isSubmitting}
              aria-invalid={Boolean(fieldErrors.slug)}
              aria-describedby={fieldErrors.slug ? 'project-slug-error' : 'project-slug-help'}
              placeholder="verandah-house"
              className="w-full bg-ksa-black border border-ksa-border px-4 py-3 text-sm text-ksa-ivory placeholder:text-ksa-muted/60 focus:border-ksa-orange focus:outline-none disabled:opacity-50"
            />

            <p id="project-slug-help" className="mt-2 text-xs text-ksa-muted">
              Public route preview:{' '}
              <span className="text-ksa-ivory">
                /projects/{formState.slug.trim() || 'project-slug'}
              </span>
            </p>

            {fieldErrors.slug ? (
              <p id="project-slug-error" role="alert" className="mt-1.5 text-xs text-ksa-orange">
                {fieldErrors.slug}
              </p>
            ) : null}

            {slugChangedOnPublished ? (
              <div
                role="status"
                className="mt-3 border border-ksa-orange/60 bg-ksa-black/75 p-3 text-xs text-ksa-ivory flex items-start gap-2.5"
              >
                <AlertTriangle
                  className="w-4 h-4 text-ksa-orange shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <span>
                  Warning: Changing the URL slug of a published project alters its public URL and
                  may break existing links.
                </span>
              </div>
            ) : null}
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between gap-2 mb-2">
            <label
              htmlFor="project-short-desc"
              className="block font-display text-xs uppercase tracking-[0.18em] text-ksa-ivory"
            >
              Short Description
            </label>
            <span className="text-xs text-ksa-muted">
              {formState.shortDescription.trim().length} / 400
            </span>
          </div>
          <textarea
            id="project-short-desc"
            name="shortDescription"
            rows={3}
            maxLength={400}
            value={formState.shortDescription}
            onChange={(event) => updateFormField('shortDescription', event.target.value)}
            disabled={isSubmitting}
            aria-invalid={Boolean(fieldErrors.shortDescription)}
            aria-describedby={fieldErrors.shortDescription ? 'project-short-error' : undefined}
            placeholder="Concise architectural summary displayed in listings and overview cards."
            className="w-full bg-ksa-black border border-ksa-border px-4 py-3 text-sm text-ksa-ivory placeholder:text-ksa-muted/60 focus:border-ksa-orange focus:outline-none disabled:opacity-50 resize-y"
          />
          {fieldErrors.shortDescription ? (
            <p id="project-short-error" role="alert" className="mt-2 text-xs text-ksa-orange">
              {fieldErrors.shortDescription}
            </p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="project-description"
            className="block font-display text-xs uppercase tracking-[0.18em] text-ksa-ivory mb-2"
          >
            Detailed Description
          </label>
          <textarea
            id="project-description"
            name="description"
            rows={6}
            value={formState.description}
            onChange={(event) => updateFormField('description', event.target.value)}
            disabled={isSubmitting}
            placeholder="Architectural narrative, spatial strategy, materials, and context."
            className="w-full bg-ksa-black border border-ksa-border px-4 py-3 text-sm text-ksa-ivory placeholder:text-ksa-muted/60 focus:border-ksa-orange focus:outline-none disabled:opacity-50 resize-y"
          />
        </div>
      </section>

      {/* Section 2: Project Classification */}
      <section
        aria-labelledby="section-classification"
        className="border border-ksa-border bg-ksa-surface p-5 sm:p-8 space-y-6"
      >
        <div className="border-b border-ksa-border pb-4">
          <p className="ksa-eyebrow mb-1.5">02</p>
          <h2 id="section-classification" className="font-display text-xl text-ksa-ivory">
            Project Classification
          </h2>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <fieldset className="space-y-3">
            <legend className="font-display text-xs uppercase tracking-[0.18em] text-ksa-ivory">
              Sector <span className="text-ksa-orange">*</span>
            </legend>
            <div className="grid grid-cols-2 gap-3">
              {PROJECT_SECTORS.map((sectorOption) => {
                const selected = formState.sector === sectorOption
                return (
                  <label
                    key={sectorOption}
                    className={`flex items-center justify-center px-4 py-3 border text-sm font-display tracking-wide cursor-pointer transition-colors ${
                      selected
                        ? 'border-ksa-orange bg-ksa-black text-ksa-orange'
                        : 'border-ksa-border bg-ksa-black/60 text-ksa-ivory hover:border-ksa-ivory/50'
                    }`}
                  >
                    <input
                      type="radio"
                      name="sector"
                      value={sectorOption}
                      checked={selected}
                      onChange={(event) => updateFormField('sector', event.target.value)}
                      disabled={isSubmitting}
                      className="sr-only"
                    />
                    <span>{sectorOption}</span>
                  </label>
                )
              })}
            </div>
            {fieldErrors.sector ? (
              <p role="alert" className="text-xs text-ksa-orange">
                {fieldErrors.sector}
              </p>
            ) : null}
          </fieldset>

          <div>
            <label
              htmlFor="project-status"
              className="block font-display text-xs uppercase tracking-[0.18em] text-ksa-ivory mb-3"
            >
              Project Stage <span className="text-ksa-orange">*</span>
            </label>
            <select
              id="project-status"
              name="projectStatus"
              value={formState.projectStatus}
              onChange={(event) => updateFormField('projectStatus', event.target.value)}
              disabled={isSubmitting}
              aria-invalid={Boolean(fieldErrors.projectStatus)}
              className="w-full bg-ksa-black border border-ksa-border px-4 py-3 text-sm text-ksa-ivory focus:border-ksa-orange focus:outline-none disabled:opacity-50"
            >
              {PROJECT_STATUSES.map((statusOption) => (
                <option key={statusOption} value={statusOption}>
                  {statusOption}
                </option>
              ))}
            </select>
            {fieldErrors.projectStatus ? (
              <p role="alert" className="mt-2 text-xs text-ksa-orange">
                {fieldErrors.projectStatus}
              </p>
            ) : null}
          </div>
        </div>

        <fieldset className="space-y-3">
          <legend className="font-display text-xs uppercase tracking-[0.18em] text-ksa-ivory">
            Associated Studio Services
          </legend>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {ADMIN_SERVICE_OPTIONS.map((service) => {
              const checked = formState.services.includes(service.slug)
              return (
                <label
                  key={service.slug}
                  className={`flex items-center gap-3 px-4 py-3 border text-sm cursor-pointer transition-colors ${
                    checked
                      ? 'border-ksa-orange bg-ksa-black text-ksa-ivory'
                      : 'border-ksa-border bg-ksa-black/60 text-ksa-muted hover:text-ksa-ivory'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => handleServiceToggle(service.slug)}
                    disabled={isSubmitting}
                    className="h-4 w-4 accent-[#EC963D]"
                  />
                  <span>{service.title}</span>
                </label>
              )
            })}
          </div>
        </fieldset>
      </section>

      {/* Section 3: Project Details */}
      <section
        aria-labelledby="section-details"
        className="border border-ksa-border bg-ksa-surface p-5 sm:p-8 space-y-6"
      >
        <div className="border-b border-ksa-border pb-4">
          <p className="ksa-eyebrow mb-1.5">03</p>
          <h2 id="section-details" className="font-display text-xl text-ksa-ivory">
            Project Details
          </h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
          <div>
            <label
              htmlFor="project-location"
              className="block font-display text-xs uppercase tracking-[0.18em] text-ksa-ivory mb-2"
            >
              Location
            </label>
            <input
              id="project-location"
              name="location"
              type="text"
              maxLength={160}
              value={formState.location}
              onChange={(event) => updateFormField('location', event.target.value)}
              disabled={isSubmitting}
              aria-invalid={Boolean(fieldErrors.location)}
              placeholder="e.g. Mumbai, Maharashtra"
              className="w-full bg-ksa-black border border-ksa-border px-4 py-3 text-sm text-ksa-ivory placeholder:text-ksa-muted/60 focus:border-ksa-orange focus:outline-none disabled:opacity-50"
            />
            {fieldErrors.location ? (
              <p role="alert" className="mt-2 text-xs text-ksa-orange">
                {fieldErrors.location}
              </p>
            ) : null}
          </div>

          <div>
            <label
              htmlFor="project-year"
              className="block font-display text-xs uppercase tracking-[0.18em] text-ksa-ivory mb-2"
            >
              Project Year
            </label>
            <input
              id="project-year"
              name="year"
              type="text"
              inputMode="numeric"
              maxLength={4}
              value={formState.year}
              onChange={(event) => updateFormField('year', event.target.value)}
              disabled={isSubmitting}
              aria-invalid={Boolean(fieldErrors.year)}
              aria-describedby={fieldErrors.year ? 'project-year-error' : 'project-year-help'}
              placeholder="2026"
              className="w-full bg-ksa-black border border-ksa-border px-4 py-3 text-sm text-ksa-ivory placeholder:text-ksa-muted/60 focus:border-ksa-orange focus:outline-none disabled:opacity-50"
            />
            <p id="project-year-help" className="mt-1.5 text-xs text-ksa-muted">
              Optional 4-digit year (e.g. 2026).
            </p>
            {fieldErrors.year ? (
              <p id="project-year-error" role="alert" className="mt-1.5 text-xs text-ksa-orange">
                {fieldErrors.year}
              </p>
            ) : null}
          </div>
        </div>
      </section>

      {/* Section 4: Portfolio Configuration */}
      <section
        aria-labelledby="section-portfolio-config"
        className="border border-ksa-border bg-ksa-surface p-5 sm:p-8 space-y-6"
      >
        <div className="border-b border-ksa-border pb-4">
          <p className="ksa-eyebrow mb-1.5">04</p>
          <h2 id="section-portfolio-config" className="font-display text-xl text-ksa-ivory">
            Portfolio Configuration
          </h2>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
          <label className="border border-ksa-border bg-ksa-black/60 p-4 flex items-start gap-3 cursor-pointer">
            <input
              id="project-featured"
              name="featured"
              type="checkbox"
              checked={formState.featured}
              onChange={(event) => updateFormField('featured', event.target.checked)}
              disabled={isSubmitting}
              className="mt-1 h-4 w-4 accent-[#EC963D]"
            />
            <span className="space-y-1">
              <span className="block font-display text-sm text-ksa-ivory">
                Featured Commission
              </span>
              <span className="block text-xs text-ksa-muted leading-relaxed">
                Prioritizes this project in Selected Work once published. Does not expose Draft
                records.
              </span>
            </span>
          </label>

          <div>
            <label
              htmlFor="project-sort-order"
              className="block font-display text-xs uppercase tracking-[0.18em] text-ksa-ivory mb-2"
            >
              Display Order
            </label>
            <input
              id="project-sort-order"
              name="sortOrder"
              type="number"
              step="1"
              value={formState.sortOrder}
              onChange={(event) => updateFormField('sortOrder', event.target.value)}
              disabled={isSubmitting}
              aria-invalid={Boolean(fieldErrors.sortOrder)}
              aria-describedby="project-sort-help"
              className="w-full bg-ksa-black border border-ksa-border px-4 py-3 text-sm text-ksa-ivory focus:border-ksa-orange focus:outline-none disabled:opacity-50"
            />
            <p id="project-sort-help" className="mt-1.5 text-xs text-ksa-muted">
              Lower numbers appear earlier in portfolio grids (default 100).
            </p>
            {fieldErrors.sortOrder ? (
              <p role="alert" className="mt-1.5 text-xs text-ksa-orange">
                {fieldErrors.sortOrder}
              </p>
            ) : null}
          </div>

          <div className="border border-ksa-border bg-ksa-black/60 p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-display text-xs uppercase tracking-[0.18em] text-ksa-muted">
                Publication Status
              </span>
              <PublicationBadge status={isEdit ? initialProject?.publicationStatus : 'Draft'} />
            </div>
            <p className="text-xs text-ksa-muted leading-relaxed flex items-start gap-2">
              <Lock className="w-3.5 h-3.5 text-ksa-orange shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                {isEdit
                  ? 'Visibility and public asset sync are managed in Media Manager & Publishing below.'
                  : 'All new projects start as Draft. Save this Draft first to upload media and publish.'}
              </span>
            </p>
          </div>
        </div>
      </section>

      {!isEdit ? (
        <section
          aria-labelledby="section-media-summary"
          className="border border-ksa-border bg-ksa-surface p-5 sm:p-8 space-y-5"
        >
          <div className="border-b border-ksa-border pb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="ksa-eyebrow mb-1.5">05</p>
              <h2 id="section-media-summary" className="font-display text-xl text-ksa-ivory">
                Media &amp; Visual Plates
              </h2>
            </div>
            <span className="font-display text-[10px] uppercase tracking-[0.18em] border border-ksa-border px-2.5 py-1 text-ksa-orange">
              Next Step After Creating Draft
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-[auto_1fr] gap-5 items-center border border-ksa-border bg-ksa-black/60 p-4 sm:p-5">
            {coverUrl ? (
              <img
                src={buildCloudinaryUrl(coverUrl, { width: 360 })}
                alt={initialProject?.coverImage?.alt || initialProject?.title || 'Project cover'}
                width={160}
                height={106}
                className="w-40 h-28 object-cover border border-ksa-border bg-ksa-black"
              />
            ) : (
              <div className="w-40 h-28 border border-ksa-border bg-ksa-black flex flex-col items-center justify-center gap-1.5 text-ksa-muted/60">
                <ImageIcon className="w-5 h-5" aria-hidden="true" />
                <span className="font-display text-[10px] uppercase tracking-[0.16em]">
                  No Cover Set
                </span>
              </div>
            )}

            <div className="space-y-2">
              <p className="font-display text-sm text-ksa-ivory">
                Save this Draft first to attach Cloudinary media
              </p>
              <p className="text-xs sm:text-sm text-ksa-muted leading-relaxed">
                Signed image, floor plan, drawing, and walkthrough video uploads unlock immediately
                after saving this Draft record. ({attachedMediaCount} plates attached)
              </p>
            </div>
          </div>
        </section>
      ) : null}

      {/* Bottom Actions */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-ksa-border pt-6">
        <p className="text-xs text-ksa-muted">
          {isDirty ? 'Unsaved changes present.' : 'All fields synchronized with saved record.'}
        </p>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleLeaveToProjects}
            disabled={isSubmitting}
            className="ksa-btn-outline cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>

          <button
            type="submit"
            disabled={isSubmitting}
            className="ksa-btn-primary cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                <span>{isEdit ? 'Saving…' : 'Creating Draft…'}</span>
              </>
            ) : (
              <>
                <Save className="w-4 h-4" aria-hidden="true" />
                <span>{isEdit ? 'Save Changes' : 'Save Draft'}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </form>
  )
}
