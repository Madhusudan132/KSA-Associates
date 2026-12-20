import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertCircle, ArrowLeft, FolderOpen, Lock, RefreshCw, Trash2 } from 'lucide-react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import AdminMediaManager from '../../components/admin/AdminMediaManager'
import AdminProjectForm from '../../components/admin/AdminProjectForm'
import DeleteProjectDialog from '../../components/admin/DeleteProjectDialog'
import { siteConfig } from '../../config/siteConfig'
import { useUnsavedChanges } from '../../hooks/useUnsavedChanges'
import { ADMIN_PROJECTS_PATH } from '../../lib/adminPaths'
import { useDocumentMetadata } from '../../lib/seo'
import { deleteDraftProjectWithAssets } from '../../services/adminMediaService'
import {
  ATOMIC_DELETION_DISABLED_REASON,
  ATOMIC_PROJECT_DELETION_ENABLED,
  deleteAdminDraftProject,
  fetchAdminProjectById,
  isAbortError,
  updateAdminProject,
} from '../../services/adminProjectsService'

export default function AdminProjectEditPage() {
  const { id } = useParams()
  const location = useLocation()
  const navigate = useNavigate()
  const { clearDirtyState, runAllowedNavigation } = useUnsavedChanges()

  const [project, setProject] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notFound, setNotFound] = useState(false)
  const [reloadSeq, setReloadSeq] = useState(0)

  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const deleteLockRef = useRef(false)

  useDocumentMetadata({
    title: `${project?.title ? `Edit ${project.title}` : 'Edit Project'} | ${siteConfig.brand.name}`,
    description: 'Edit architectural project details for Koushal Suthar & Associates.',
    robots: 'noindex, nofollow',
  })

  const handleRetry = useCallback(() => {
    setLoading(true)
    setError('')
    setNotFound(false)
    setReloadSeq((s) => s + 1)
  }, [])

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()

    fetchAdminProjectById(id, { signal: controller.signal })
      .then((record) => {
        if (cancelled) return
        if (!record) {
          setProject(null)
          setNotFound(true)
        } else {
          setProject(record)
          setNotFound(false)
        }
        setError('')
      })
      .catch((err) => {
        if (cancelled || isAbortError(err)) return
        setProject(null)
        setNotFound(false)
        setError(err instanceof Error ? err.message : 'Unable to load project details.')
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
  }, [id, reloadSeq])

  const handleSave = async (formValues) => {
    const updated = await updateAdminProject(id, formValues)
    setProject(updated)
    return updated
  }

  const refreshProjectSilently = useCallback(async () => {
    const refreshed = await fetchAdminProjectById(id)
    if (refreshed) {
      setProject(refreshed)
    }
    return refreshed
  }, [id])

  const handleConfirmDelete = async (target) => {
    if (!target || deleteLockRef.current || isDeleting) return
    deleteLockRef.current = true
    setIsDeleting(true)
    setDeleteError('')

    try {
      if (target.deletionEligibility?.eligible) {
        await deleteAdminDraftProject(target.id)
      } else if (target.deletionEligibility?.canDeleteWithMedia) {
        await deleteDraftProjectWithAssets(target.id)
      } else {
        throw new Error('This project cannot be deleted in its current state.')
      }
      const deletedTitle = target.title
      setDeleteDialogOpen(false)
      clearDirtyState()
      runAllowedNavigation(() => {
        navigate(ADMIN_PROJECTS_PATH, {
          replace: true,
          state: { deletedTitle },
        })
      })
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Unable to delete draft project.')
      try {
        const refreshed = await fetchAdminProjectById(id)
        if (refreshed) {
          setProject(refreshed)
        }
      } catch {
        // Keep current view intact when refresh also fails (e.g. offline/expired session)
      }
    } finally {
      deleteLockRef.current = false
      setIsDeleting(false)
    }
  }

  const justCreatedMessage = location.state?.justCreated
    ? 'Draft project created. Continue refining project details below.'
    : ''

  if (loading) {
    return (
      <div className="space-y-6" aria-busy="true" aria-label="Loading project editor">
        <div className="h-8 w-56 bg-ksa-surface border border-ksa-border animate-pulse" />
        <div className="h-64 bg-ksa-surface border border-ksa-border animate-pulse" />
        <div className="h-48 bg-ksa-surface border border-ksa-border animate-pulse" />
      </div>
    )
  }

  if (error) {
    return (
      <div role="alert" className="border border-ksa-orange/60 bg-ksa-surface p-7 sm:p-10 space-y-5">
        <div className="flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-ksa-orange shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-2">
            <h1 className="font-display text-2xl text-ksa-ivory">Unable to load project</h1>
            <p className="text-sm text-ksa-muted leading-relaxed">{error}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleRetry}
            className="ksa-btn-primary cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            <span>Retry</span>
          </button>
          <Link to={ADMIN_PROJECTS_PATH} className="ksa-btn-outline">
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>Back to Projects</span>
          </Link>
        </div>
      </div>
    )
  }

  if (notFound || !project) {
    return (
      <div className="border border-ksa-border bg-ksa-surface p-8 sm:p-12 text-center space-y-4">
        <FolderOpen className="w-8 h-8 text-ksa-orange mx-auto" aria-hidden="true" />
        <h1 className="font-display text-2xl text-ksa-ivory">Project record not found</h1>
        <p className="text-sm text-ksa-muted max-w-md mx-auto leading-relaxed">
          The requested project does not exist or may have been removed.
        </p>
        <div className="pt-2">
          <Link to={ADMIN_PROJECTS_PATH} className="ksa-btn-outline">
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>Back to Projects</span>
          </Link>
        </div>
      </div>
    )
  }

  const eligibleEmpty = Boolean(project.deletionEligibility?.eligible)
  const canDeleteWithMedia = Boolean(project.deletionEligibility?.canDeleteWithMedia)
  const canDelete = ATOMIC_PROJECT_DELETION_ENABLED && (eligibleEmpty || canDeleteWithMedia)
  const disabledReason = !ATOMIC_PROJECT_DELETION_ENABLED
    ? ATOMIC_DELETION_DISABLED_REASON
    : project.deletionEligibility?.reason || 'This project is protected from deletion.'

  return (
    <div className="space-y-8">
      <AdminProjectForm
        key={project.id}
        mode="edit"
        initialProject={project}
        initialSuccessMessage={justCreatedMessage}
        onSubmit={handleSave}
        onNavigateAway={(target) => navigate(target || ADMIN_PROJECTS_PATH)}
      />

      <AdminMediaManager project={project} onRefreshProject={refreshProjectSilently} />

      {/* Section 6: Draft Deletion Control */}
      <section
        aria-labelledby="section-draft-deletion"
        className="border border-ksa-border bg-ksa-surface p-5 sm:p-8 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-5"
      >
        <div className="space-y-1.5 max-w-2xl">
          <p className="ksa-eyebrow">Draft Governance</p>
          <h2 id="section-draft-deletion" className="font-display text-lg text-ksa-ivory">
            {canDeleteWithMedia && !eligibleEmpty
              ? 'Delete Draft & Attached Assets'
              : 'Remove Empty Draft Project'}
          </h2>
          <p className="text-xs sm:text-sm text-ksa-muted leading-relaxed">
            {ATOMIC_PROJECT_DELETION_ENABLED && eligibleEmpty
              ? 'This Draft contains an empty cover record, zero media plates, and zero linked client inquiries. Database validation will re-verify eligibility before deletion.'
              : canDelete
                ? `This Draft has ${project.mediaCount ?? 0} attached media plate(s) and zero client inquiries. Deleting it will remove all attached Cloudinary assets before deleting the project record.`
                : disabledReason}
          </p>
        </div>

        {canDelete ? (
          <button
            type="button"
            onClick={() => {
              setDeleteError('')
              setDeleteDialogOpen(true)
            }}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 border border-ksa-border text-ksa-ivory hover:border-ksa-orange hover:text-ksa-orange font-display text-xs uppercase tracking-[0.16em] transition-colors cursor-pointer shrink-0 self-start sm:self-auto"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{canDeleteWithMedia && !eligibleEmpty ? 'Delete Draft & Media' : 'Delete Project'}</span>
          </button>
        ) : (
          <button
            type="button"
            disabled
            title={disabledReason}
            aria-label={`Delete unavailable for ${project.title}: ${disabledReason}`}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 border border-ksa-border/50 text-ksa-muted/50 font-display text-xs uppercase tracking-[0.16em] cursor-not-allowed select-none shrink-0 self-start sm:self-auto"
          >
            <Lock className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{ATOMIC_PROJECT_DELETION_ENABLED ? 'Protected' : 'Delete Locked'}</span>
          </button>
        )}
      </section>

      <DeleteProjectDialog
        project={project}
        isOpen={deleteDialogOpen}
        isDeleting={isDeleting}
        error={deleteError}
        onCancel={() => {
          if (!isDeleting) {
            setDeleteDialogOpen(false)
            setDeleteError('')
          }
        }}
        onConfirm={handleConfirmDelete}
      />
    </div>
  )
}
