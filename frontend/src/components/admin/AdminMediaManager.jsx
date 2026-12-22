import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Eye,
  Film,
  Globe,
  Image as ImageIcon,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { MEDIA_TYPES } from '../../services/projectsService'
import {
  checkProjectCdnLockdown,
  deleteProjectMediaItem,
  fetchSignedProjectDeliveryUrls,
  inferMediaTypeFromFile,
  reconcileProjectMedia,
  reorderProjectMedia,
  requestSignedUpload,
  setProjectCoverMedia,
  syncProjectPublicationStatus,
  updateProjectMediaMetadata,
  uploadFileWithSignedParams,
  validateMediaFileSelection,
  verifyAndSaveUploadedAsset,
} from '../../services/adminMediaService'
import { PublicationBadge } from './AdminStatusBadge'
import DeleteMediaDialog from './DeleteMediaDialog'
import DraftProjectPreviewModal from './DraftProjectPreviewModal'

function formatBytes(bytes) {
  const num = Number(bytes)
  if (!Number.isFinite(num) || num <= 0) return ''
  if (num < 1024 * 1024) return `${Math.max(1, Math.round(num / 1024))} KB`
  return `${(num / (1024 * 1024)).toFixed(1)} MB`
}

function MediaPlateRow({
  item,
  index,
  totalCount,
  isCover,
  signedUrls,
  busyAction,
  onSetCover,
  onMove,
  onSaveMeta,
  onReplaceFile,
  onRequestDelete,
}) {
  const [category, setCategory] = useState(item.type)
  const [alt, setAlt] = useState(item.alt || '')
  const [caption, setCaption] = useState(item.caption || '')
  const [savingMeta, setSavingMeta] = useState(false)
  const [metaSaved, setMetaSaved] = useState(false)
  const [metaError, setMetaError] = useState('')
  const replaceInputRef = useRef(null)

  const isVideo = item.type === 'Video' || item.cloudinaryResourceType === 'video'
  const previewSrc =
    signedUrls?.thumbnailUrl || signedUrls?.url || item.thumbnailUrl || item.url || ''
  const videoStreamSrc = signedUrls?.fullUrl || signedUrls?.url || item.url || ''
  const posterSrc = signedUrls?.posterUrl || item.posterUrl || ''
  const isProtected = item.cloudinaryDeliveryType === 'authenticated'

  const metaDirty =
    category !== item.type || alt !== (item.alt || '') || caption !== (item.caption || '')

  const handleMetaSubmit = async () => {
    setSavingMeta(true)
    setMetaError('')
    setMetaSaved(false)
    try {
      await onSaveMeta(item.id, {
        type: isVideo ? 'Video' : category,
        alt,
        caption,
        syncCover: isCover,
      })
      setMetaSaved(true)
    } catch (err) {
      setMetaError(err instanceof Error ? err.message : 'Unable to save media details.')
    } finally {
      setSavingMeta(false)
    }
  }

  return (
    <article className="border border-ksa-border bg-ksa-black/60 p-4 sm:p-5 grid grid-cols-1 lg:grid-cols-[260px_1fr] gap-5 items-start">
      {/* Preview Frame */}
      <div className="space-y-2.5">
        <div className="aspect-[3/2] w-full border border-ksa-border bg-ksa-black overflow-hidden relative flex items-center justify-center">
          {isVideo ? (
            videoStreamSrc ? (
              <video
                key={videoStreamSrc}
                controls
                playsInline
                preload="metadata"
                poster={posterSrc || undefined}
                className="w-full h-full object-contain bg-black"
              >
                <source src={videoStreamSrc} />
              </video>
            ) : (
              <div className="flex flex-col items-center gap-1.5 text-ksa-muted text-xs">
                <Film className="w-5 h-5 text-ksa-orange" aria-hidden="true" />
                <span>Signing video stream…</span>
              </div>
            )
          ) : previewSrc ? (
            <img
              src={previewSrc}
              alt={alt || item.type}
              width={item.width || 960}
              height={item.height || 640}
              loading="lazy"
              className={`w-full h-full ${
                item.type === 'Architectural Drawing' || item.type === 'Floor Plan'
                  ? 'object-contain p-2 bg-[#080808]'
                  : 'object-cover'
              }`}
            />
          ) : (
            <div className="flex flex-col items-center gap-1.5 text-ksa-muted text-xs">
              <ImageIcon className="w-5 h-5 text-ksa-muted/60" aria-hidden="true" />
              <span>Preview loading…</span>
            </div>
          )}

          {isCover ? (
            <span className="absolute top-2 left-2 inline-flex items-center gap-1 bg-ksa-orange text-black px-2 py-0.5 font-display text-[10px] uppercase tracking-[0.16em] font-medium">
              <Star className="w-3 h-3 fill-black" aria-hidden="true" />
              <span>Cover</span>
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ksa-muted">
          <span>
            {item.width && item.height ? `${item.width}×${item.height}` : 'Dimensions N/A'}
            {item.fileSizeBytes ? ` · ${formatBytes(item.fileSizeBytes)}` : ''}
          </span>
          <span
            className={`inline-flex items-center gap-1 font-display text-[10px] uppercase tracking-[0.14em] px-2 py-0.5 border ${
              isProtected
                ? 'border-ksa-orange/50 text-ksa-orange'
                : 'border-ksa-border text-ksa-ivory'
            }`}
          >
            {isProtected ? (
              <Lock className="w-2.5 h-2.5" aria-hidden="true" />
            ) : (
              <Globe className="w-2.5 h-2.5" aria-hidden="true" />
            )}
            <span>{isProtected ? 'Private Draft' : 'Public CDN'}</span>
          </span>
        </div>
      </div>

      {/* Controls & Metadata */}
      <div className="space-y-4 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ksa-border pb-3">
          <div className="flex items-center gap-2.5">
            <span className="font-display text-xs tracking-[0.18em] text-ksa-orange">
              Plate {String(index + 1).padStart(2, '0')}
            </span>
            <span className="text-xs text-ksa-muted">· {item.type}</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Accessible Gallery Reordering */}
            <button
              type="button"
              onClick={() => onMove(index, -1)}
              disabled={index === 0 || busyAction}
              aria-label={`Move ${caption || item.type} earlier in gallery`}
              className="w-8 h-8 inline-flex items-center justify-center border border-ksa-border text-ksa-ivory hover:border-ksa-orange hover:text-ksa-orange disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
            >
              <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => onMove(index, 1)}
              disabled={index === totalCount - 1 || busyAction}
              aria-label={`Move ${caption || item.type} later in gallery`}
              className="w-8 h-8 inline-flex items-center justify-center border border-ksa-border text-ksa-ivory hover:border-ksa-orange hover:text-ksa-orange disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
            >
              <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
            </button>

            {!isVideo ? (
              <button
                type="button"
                onClick={() => onSetCover(item.id)}
                disabled={isCover || busyAction}
                className={`px-3 py-1.5 border font-display text-[10px] uppercase tracking-[0.16em] transition-colors ${
                  isCover
                    ? 'border-ksa-orange bg-ksa-orange/15 text-ksa-orange cursor-default'
                    : 'border-ksa-border text-ksa-ivory hover:border-ksa-orange hover:text-ksa-orange cursor-pointer disabled:opacity-40'
                }`}
              >
                {isCover ? 'Active Cover' : 'Set as Cover'}
              </button>
            ) : null}

            <input
              ref={replaceInputRef}
              type="file"
              accept={
                isVideo
                  ? 'video/mp4,video/webm,video/quicktime'
                  : 'image/jpeg,image/png,image/webp,image/avif'
              }
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) onReplaceFile(item, file)
              }}
            />
            <button
              type="button"
              onClick={() => replaceInputRef.current?.click()}
              disabled={busyAction}
              className="px-3 py-1.5 border border-ksa-border text-ksa-ivory hover:border-ksa-orange hover:text-ksa-orange font-display text-[10px] uppercase tracking-[0.16em] cursor-pointer disabled:opacity-40"
            >
              Replace
            </button>

            <button
              type="button"
              onClick={() => onRequestDelete(item)}
              disabled={busyAction}
              aria-label={`Remove ${caption || item.type}`}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-ksa-border text-ksa-muted hover:border-ksa-orange hover:text-ksa-orange font-display text-[10px] uppercase tracking-[0.16em] cursor-pointer disabled:opacity-40"
            >
              <Trash2 className="w-3 h-3" aria-hidden="true" />
              <span>Remove</span>
            </button>
          </div>
        </div>

        {/* Metadata Inputs */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label
              htmlFor={`media-cat-${item.id}`}
              className="block font-display text-[10px] uppercase tracking-[0.16em] text-ksa-muted mb-1"
            >
              Category
            </label>
            <select
              id={`media-cat-${item.id}`}
              value={category}
              disabled={isVideo || savingMeta || busyAction}
              onChange={(event) => {
                setCategory(event.target.value)
                setMetaSaved(false)
              }}
              className="w-full bg-ksa-black border border-ksa-border px-3 py-2 text-xs text-ksa-ivory focus:border-ksa-orange focus:outline-none disabled:opacity-60"
            >
              {MEDIA_TYPES.filter((type) => (isVideo ? type === 'Video' : type !== 'Video')).map(
                (type) => (
                  <option key={type} value={type}>
                    {type}
                  </option>
                )
              )}
            </select>
          </div>

          <div className="sm:col-span-2">
            <label
              htmlFor={`media-alt-${item.id}`}
              className="block font-display text-[10px] uppercase tracking-[0.16em] text-ksa-muted mb-1"
            >
              Alt Text
            </label>
            <input
              id={`media-alt-${item.id}`}
              type="text"
              maxLength={300}
              value={alt}
              disabled={savingMeta}
              onChange={(event) => {
                setAlt(event.target.value)
                setMetaSaved(false)
              }}
              placeholder="Descriptive architectural alt text"
              className="w-full bg-ksa-black border border-ksa-border px-3 py-2 text-xs text-ksa-ivory placeholder:text-ksa-muted/50 focus:border-ksa-orange focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-end gap-3">
          <div className="flex-1">
            <label
              htmlFor={`media-caption-${item.id}`}
              className="block font-display text-[10px] uppercase tracking-[0.16em] text-ksa-muted mb-1"
            >
              Plate Caption
            </label>
            <input
              id={`media-caption-${item.id}`}
              type="text"
              maxLength={500}
              value={caption}
              disabled={savingMeta}
              onChange={(event) => {
                setCaption(event.target.value)
                setMetaSaved(false)
              }}
              placeholder="Optional caption displayed in gallery & lightbox"
              className="w-full bg-ksa-black border border-ksa-border px-3 py-2 text-xs text-ksa-ivory placeholder:text-ksa-muted/50 focus:border-ksa-orange focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={handleMetaSubmit}
            disabled={!metaDirty || savingMeta || busyAction}
            className="px-4 py-2 border border-ksa-border text-ksa-ivory hover:border-ksa-orange hover:text-ksa-orange disabled:opacity-40 font-display text-[10px] uppercase tracking-[0.16em] cursor-pointer disabled:cursor-not-allowed shrink-0"
          >
            {savingMeta ? 'Saving…' : 'Save Plate Details'}
          </button>
        </div>

        {metaError ? (
          <p role="alert" className="text-xs text-ksa-orange">
            {metaError}
          </p>
        ) : null}
        {metaSaved ? (
          <p className="text-xs text-ksa-ivory flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-ksa-orange" aria-hidden="true" />
            <span>Plate details saved.</span>
          </p>
        ) : null}
      </div>
    </article>
  )
}

export default function AdminMediaManager({ project, onRefreshProject }) {
  const fileInputRef = useRef(null)
  const activeXhrsRef = useRef(new Map())
  const pendingVerifyRef = useRef(new Map())
  const verifyingLockRef = useRef(new Set())

  const [defaultCategory, setDefaultCategory] = useState('Image')
  const [isDragging, setIsDragging] = useState(false)
  const [uploads, setUploads] = useState([])
  const [signedDelivery, setSignedDelivery] = useState(null)
  const [busyAction, setBusyAction] = useState(false)
  const visibilityLockRef = useRef(false)
  const [publicationState, setPublicationState] = useState('idle')
  const [visibilityBusy, setVisibilityBusy] = useState(false)
  const [statusMessage, setStatusMessage] = useState('')
  const [errorMessage, setErrorMessage] = useState('')
  const [pendingCdnUrls, setPendingCdnUrls] = useState([])
  const [checkingCdn, setCheckingCdn] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [isDeletingMedia, setIsDeletingMedia] = useState(false)
  const [deleteMediaError, setDeleteMediaError] = useState('')
  const [previewOpen, setPreviewOpen] = useState(false)

  const projectId = project?.id || ''
  const projectUpdatedAt = project?.updatedAt || ''
  const projectMediaCount = project?.media?.length || 0
  const projectPubStatus = project?.publicationStatus || 'Draft'
  const remoteLockHeld = Boolean(project?.activePublicationLockHeld)

  const refreshSignedUrls = useCallback(async () => {
    if (!projectId) return
    try {
      const signed = await fetchSignedProjectDeliveryUrls(projectId)
      setSignedDelivery(signed)
    } catch {
      // Non-fatal fallback; UI preserves media metadata and allows retry
    }
  }, [projectId])

  useEffect(() => {
    if (!projectId) return undefined
    let active = true
    fetchSignedProjectDeliveryUrls(projectId)
      .then((signed) => {
        if (active) {
          setSignedDelivery(signed)
        }
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [projectId, projectUpdatedAt, projectMediaCount, projectPubStatus])

  const updateUploadEntry = useCallback((queueId, patch) => {
    setUploads((prev) =>
      prev.map((entry) => (entry.queueId === queueId ? { ...entry, ...patch } : entry))
    )
  }, [])

  const executeUploadTask = useCallback(
    async (task) => {
      const { queueId, file, mediaType, replaceMediaId = '' } = task

      // Phase 13.2.12: Verification-only retry when Cloudinary upload already succeeded.
      const pendingVerify = pendingVerifyRef.current.get(queueId)
      if (pendingVerify) {
        if (verifyingLockRef.current.has(queueId)) return
        verifyingLockRef.current.add(queueId)
        updateUploadEntry(queueId, { status: 'verifying', progress: 98, error: '' })
        try {
          await verifyAndSaveUploadedAsset(pendingVerify)
          pendingVerifyRef.current.delete(queueId)
          updateUploadEntry(queueId, {
            status: 'completed',
            progress: 100,
            error: '',
            hasPendingVerification: false,
          })
          await onRefreshProject()
          await refreshSignedUrls()
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Verification failed.'
          const terminal = /expired|no longer available|incompatible|already registered|not found/i.test(msg)
          updateUploadEntry(queueId, {
            status: 'error',
            error: terminal
              ? `${msg} Automatic re-upload is blocked; check storage recovery before uploading again.`
              : `${msg} Click Retry Verification to retry registration without re-uploading.`,
            hasPendingVerification: !terminal,
          })
          if (terminal) {
            pendingVerifyRef.current.delete(queueId)
          }
        } finally {
          verifyingLockRef.current.delete(queueId)
        }
        return
      }

      const validation = validateMediaFileSelection(file, mediaType)
      if (!validation.valid) {
        updateUploadEntry(queueId, {
          status: 'error',
          progress: 0,
          error: validation.error,
        })
        return
      }

      updateUploadEntry(queueId, {
        status: 'uploading',
        progress: 2,
        error: '',
        hasPendingVerification: false,
      })

      try {
        const signedPayload = await requestSignedUpload(project.id, file, mediaType)
        const uploaded = await uploadFileWithSignedParams({
          file,
          signedPayload,
          onProgress: (pct) => {
            updateUploadEntry(queueId, {
              progress: Math.min(96, Math.max(5, pct)),
            })
          },
          onXhrReady: (xhr) => {
            activeXhrsRef.current.set(queueId, xhr)
          },
        })

        activeXhrsRef.current.delete(queueId)
        const verifyPayload = {
          projectId: project.id,
          publicId: uploaded.public_id,
          draftPublicId: signedPayload.draftPublicId || '',
          version: uploaded.version,
          cloudinarySignature: uploaded.signature,
          mediaType,
          alt: project.title,
          replaceMediaId,
        }
        pendingVerifyRef.current.set(queueId, verifyPayload)
        updateUploadEntry(queueId, {
          status: 'verifying',
          progress: 98,
          hasPendingVerification: true,
        })

        verifyingLockRef.current.add(queueId)
        try {
          await verifyAndSaveUploadedAsset(verifyPayload)
        } finally {
          verifyingLockRef.current.delete(queueId)
        }

        pendingVerifyRef.current.delete(queueId)
        updateUploadEntry(queueId, {
          status: 'completed',
          progress: 100,
          error: '',
          hasPendingVerification: false,
        })
        await onRefreshProject()
        await refreshSignedUrls()
      } catch (err) {
        activeXhrsRef.current.delete(queueId)
        const cancelled = err?.name === 'AbortError'
        const hasPending = pendingVerifyRef.current.has(queueId)
        updateUploadEntry(queueId, {
          status: cancelled ? 'cancelled' : 'error',
          hasPendingVerification: hasPending,
          error: cancelled
            ? 'Upload cancelled.'
            : err instanceof Error
              ? err.message
              : 'Upload failed.',
        })
      }
    },
    [onRefreshProject, project.id, project.title, refreshSignedUrls, updateUploadEntry]
  )

  const enqueueFiles = useCallback(
    (fileList, forcedReplaceItem = null) => {
      if (visibilityBusy || busyAction || remoteLockHeld) return
      const files = Array.from(fileList || [])
      if (files.length === 0) return

      setErrorMessage('')
      setStatusMessage('')

      const newTasks = files.map((file) => {
        const mediaType = forcedReplaceItem
          ? forcedReplaceItem.type
          : inferMediaTypeFromFile(file, defaultCategory)

        return {
          queueId: `up-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          file,
          fileName: file.name,
          fileSize: file.size,
          mediaType,
          replaceMediaId: forcedReplaceItem?.id || '',
          status: 'queued',
          progress: 0,
          error: '',
        }
      })

      setUploads((prev) => [...newTasks, ...prev].slice(0, 20))
      newTasks.forEach((task) => {
        executeUploadTask(task)
      })
    },
    [busyAction, defaultCategory, executeUploadTask, remoteLockHeld, visibilityBusy]
  )

  const handleCancelUpload = (queueId) => {
    const xhr = activeXhrsRef.current.get(queueId)
    if (xhr) {
      xhr.abort()
      activeXhrsRef.current.delete(queueId)
    }
  }

  const handleSetCover = async (mediaId) => {
    setBusyAction(true)
    setErrorMessage('')
    setStatusMessage('')
    try {
      await setProjectCoverMedia(project.id, mediaId)
      await onRefreshProject()
      await refreshSignedUrls()
      setStatusMessage('Cover image updated.')
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to set cover image.')
    } finally {
      setBusyAction(false)
    }
  }

  const handleMove = async (index, delta) => {
    const mediaList = project.media || []
    const targetIndex = index + delta
    if (targetIndex < 0 || targetIndex >= mediaList.length) return

    const reordered = [...mediaList]
    const [moved] = reordered.splice(index, 1)
    reordered.splice(targetIndex, 0, moved)

    setBusyAction(true)
    setErrorMessage('')
    setStatusMessage('')
    try {
      await reorderProjectMedia(
        project.id,
        reordered.map((m) => m.id)
      )
      await onRefreshProject()
      setStatusMessage('Gallery order updated.')
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to reorder gallery plates.')
    } finally {
      setBusyAction(false)
    }
  }

  const handleSaveMeta = async (mediaId, payload) => {
    setErrorMessage('')
    await updateProjectMediaMetadata(project.id, mediaId, payload)
    await onRefreshProject()
  }

  const handleConfirmDeleteMedia = async (media) => {
    setIsDeletingMedia(true)
    setDeleteMediaError('')
    try {
      await deleteProjectMediaItem(project.id, media.id)
      setDeleteTarget(null)
      await onRefreshProject()
      await refreshSignedUrls()
      setStatusMessage('Media plate removed from gallery and Cloudinary.')
    } catch (err) {
      setDeleteMediaError(err instanceof Error ? err.message : 'Unable to remove media plate.')
    } finally {
      setIsDeletingMedia(false)
    }
  }

  const handleVisibilityTransition = async (targetStatus) => {
    if (visibilityLockRef.current || visibilityBusy || busyAction) return
    visibilityLockRef.current = true
    setVisibilityBusy(true)
    setErrorMessage('')
    setStatusMessage('')
    setPendingCdnUrls([])
    setPublicationState(targetStatus === 'Published' ? 'publishing' : 'unpublishing')
    try {
      const res = await syncProjectPublicationStatus(project.id, targetStatus)
      await onRefreshProject()
      await refreshSignedUrls()
      if (targetStatus === 'Published') {
        if (res.outcome === 'published' && res.isPublished) {
          setPublicationState('published')
          setStatusMessage(
            `Publication successful (${res.transitionedCount ?? 0} assets verified on public CDN).`
          )
        } else if (res.outcome === 'pending' || res.mediaDeliveryPending) {
          setPublicationState('media_delivery_pending')
          setErrorMessage(
            res.assetsLockedToDraft
              ? `Public CDN delivery is still clearing prior cache (${res.pendingUrls?.length || 1} URL(s)). Assets were compensated back to private Draft storage — retry Publish Project shortly.`
              : `Public CDN delivery is still clearing prior cache (${res.pendingUrls?.length || 1} URL(s)), and some assets remain exposed on Cloudinary. Click Revert to Draft or Sync Storage.`
          )
        } else {
          setPublicationState('partial_failure')
          setErrorMessage(
            res.error || 'Publication did not complete cleanly. Use Sync Storage or retry.'
          )
        }
      } else if (res.outcome === 'unpublished' && res.isUnpublished) {
        if (
          res.invalidationStatus === 'propagating' &&
          Array.isArray(res.pendingUrls) &&
          res.pendingUrls.length > 0
        ) {
          setPublicationState('cdn_invalidation_pending')
          setPendingCdnUrls(res.pendingUrls)
          setStatusMessage(
            `Project reverted to Draft and locked on origin (${res.transitionedCount ?? 0} authenticated assets). CDN edge cache invalidation is pending for ${res.pendingUrls.length} previously accessed public URL(s).`
          )
        } else {
          setPublicationState('idle')
          setStatusMessage(
            `Project reverted to Draft (${res.transitionedCount ?? 0} assets verified as authenticated and previous public CDN URLs locked).`
          )
        }
      } else {
        setPublicationState('partial_failure')
        setErrorMessage(
          res.error || 'Revert to Draft did not verify full lockdown. Use Sync Storage or retry.'
        )
      }
    } catch (err) {
      setPublicationState('partial_failure')
      setErrorMessage(
        err instanceof Error
          ? `${err.message} Use Sync Storage or retry transition.`
          : 'Partial transition failure. Use Sync Storage or retry.'
      )
    } finally {
      visibilityLockRef.current = false
      setVisibilityBusy(false)
    }
  }

  const handleRecheckCdnLockdown = async () => {
    if (pendingCdnUrls.length === 0 || checkingCdn) return
    setCheckingCdn(true)
    setErrorMessage('')
    try {
      const res = await checkProjectCdnLockdown(project.id, pendingCdnUrls)
      const remaining = Array.isArray(res.pendingUrls) ? res.pendingUrls : []
      setPendingCdnUrls(remaining)
      if (remaining.length === 0) {
        setStatusMessage('CDN edge invalidation verified complete. All previous public URLs are now blocked.')
      } else {
        setStatusMessage(
          `CDN cache propagation still in progress (${remaining.length} URL(s) still cached at edge). Retry in a few seconds.`
        )
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to re-check CDN lockdown.')
    } finally {
      setCheckingCdn(false)
    }
  }

  const handleReconcile = async () => {
    setBusyAction(true)
    setErrorMessage('')
    setStatusMessage('')
    try {
      const res = await reconcileProjectMedia(project.id, { cleanupOrphans: true })
      await onRefreshProject()
      await refreshSignedUrls()
      setStatusMessage(
        `Storage synchronized (${res.trackedCount} tracked assets, ${res.orphanCount} orphan assets checked).`
      )
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Storage reconciliation failed.')
    } finally {
      setBusyAction(false)
    }
  }

  const mediaList = project?.media || []
  const isDraft = project?.publicationStatus === 'Draft'
  const activeCoverMediaId = project?.coverImage?.sourceMediaId || ''
  const remoteNeedsRecovery =
    project?.activePublicationState === 'recovery_required' ||
    project?.activePublicationState === 'partial_failure'
  const hasVisibilityDrift = mediaList.some((m) =>
    isDraft ? m.cloudinaryDeliveryType !== 'authenticated' : m.cloudinaryDeliveryType !== 'upload'
  )
  const operationLocked = visibilityBusy || remoteLockHeld

  const effectiveStatusLabel =
    publicationState === 'publishing' || project?.activePublicationState === 'publishing'
      ? 'Publishing & Verifying Media…'
      : publicationState === 'unpublishing' || project?.activePublicationState === 'unpublishing'
        ? 'Unpublishing & Locking Storage…'
        : publicationState === 'recovering' || remoteNeedsRecovery
          ? 'Recovery Required'
          : publicationState === 'cdn_invalidation_pending' || pendingCdnUrls.length > 0
            ? 'CDN Invalidation Pending'
            : publicationState === 'partial_failure'
              ? 'Partial Failure'
              : hasVisibilityDrift
                ? 'Reconciliation Required'
                : isDraft
                  ? 'Draft (Private)'
                  : `Published (Gen ${project?.publicationGeneration || 1})`

  return (
    <section
      aria-labelledby="admin-media-manager-heading"
      className="border border-ksa-border bg-ksa-surface p-5 sm:p-8 space-y-6"
    >
      {/* Header + Visibility Controls */}
      <div className="border-b border-ksa-border pb-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1.5">
          <p className="ksa-eyebrow">05 · Cloudinary Media &amp; Visibility</p>
          <div className="flex flex-wrap items-center gap-3">
            <h2 id="admin-media-manager-heading" className="font-display text-xl text-ksa-ivory">
              Media Manager &amp; Publishing
            </h2>
            <PublicationBadge status={project.publicationStatus} />
            <span className="border border-ksa-border px-2.5 py-0.5 font-display text-[10px] uppercase tracking-[0.16em] text-ksa-muted">
              {effectiveStatusLabel}
            </span>
          </div>
          <p className="text-xs sm:text-sm text-ksa-muted">
            {isDraft
              ? 'Assets uploaded to Draft projects use authenticated delivery and cannot be loaded directly without an authorized preview.'
              : 'Published project assets are delivered via responsive Cloudinary CDN optimization.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setPreviewOpen(true)}
            className="ksa-btn-outline py-2 px-4 text-xs cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{isDraft ? 'Draft Preview' : 'Preview Page'}</span>
          </button>

          <button
            type="button"
            onClick={handleReconcile}
            disabled={busyAction || operationLocked}
            title="Reconcile Cloudinary storage with database records"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 border border-ksa-border text-ksa-muted hover:text-ksa-ivory hover:border-ksa-orange font-display text-[11px] uppercase tracking-[0.16em] cursor-pointer disabled:opacity-45"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{remoteNeedsRecovery ? 'Recover Storage' : 'Sync Storage'}</span>
          </button>

          {isDraft ? (
            <button
              type="button"
              onClick={() => handleVisibilityTransition('Published')}
              disabled={operationLocked || busyAction}
              className="ksa-btn-primary py-2 px-5 text-xs cursor-pointer disabled:opacity-50"
            >
              {operationLocked ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  <span>Publishing…</span>
                </>
              ) : (
                <>
                  <Globe className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Publish Project</span>
                </>
              )}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => handleVisibilityTransition('Draft')}
              disabled={operationLocked || busyAction}
              className="inline-flex items-center gap-2 px-4 py-2 border border-ksa-orange/70 text-ksa-orange hover:bg-ksa-orange hover:text-black font-display text-xs uppercase tracking-[0.16em] transition-colors cursor-pointer disabled:opacity-50"
            >
              {operationLocked ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  <span>Securing Draft…</span>
                </>
              ) : (
                <>
                  <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Revert to Draft</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Feedback Alerts & Interrupted Recovery Banner */}
      {hasVisibilityDrift || remoteNeedsRecovery ? (
        <div
          role="alert"
          className="border border-ksa-orange bg-ksa-black/90 p-4 text-xs sm:text-sm text-ksa-ivory flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-ksa-orange shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              {remoteNeedsRecovery
                ? 'Interrupted publication operation detected after session reload. Click '
                : 'Reconciliation required: one or more media plates do not match this '}
              {!remoteNeedsRecovery ? `${project.publicationStatus} state. Click ` : ''}
              <strong>{isDraft ? 'Revert to Draft' : 'Publish Project'}</strong> or{' '}
              <strong>Sync Storage</strong> to recover safely.
            </span>
          </div>
        </div>
      ) : null}

      {operationLocked ? (
        <div
          role="status"
          aria-live="polite"
          className="border border-ksa-border bg-ksa-black/80 p-4 text-xs sm:text-sm text-ksa-ivory flex items-center gap-2.5"
        >
          <Loader2 className="w-4 h-4 text-ksa-orange animate-spin shrink-0" aria-hidden="true" />
          <span>
            {publicationState === 'publishing' || project?.activePublicationState === 'publishing'
              ? 'Publishing & verifying public generation CDN delivery — media edits are temporarily locked…'
              : 'Unpublishing & retiring public generation URLs — media edits are temporarily locked…'}
          </span>
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          className="border border-ksa-orange bg-ksa-black/80 p-4 text-xs sm:text-sm text-ksa-ivory flex items-start gap-2.5"
        >
          <AlertCircle className="w-4 h-4 text-ksa-orange shrink-0 mt-0.5" aria-hidden="true" />
          <span>{errorMessage}</span>
        </div>
      ) : null}

      {statusMessage ? (
        <div
          role="status"
          aria-live="polite"
          className="border border-ksa-border bg-ksa-black/80 p-4 text-xs sm:text-sm text-ksa-ivory flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-ksa-orange shrink-0 mt-0.5" aria-hidden="true" />
            <span>{statusMessage}</span>
          </div>
          {pendingCdnUrls.length > 0 ? (
            <button
              type="button"
              onClick={handleRecheckCdnLockdown}
              disabled={checkingCdn}
              className="px-3 py-1.5 border border-ksa-orange text-ksa-orange hover:bg-ksa-orange hover:text-black font-display text-[10px] uppercase tracking-[0.16em] cursor-pointer disabled:opacity-50 shrink-0"
            >
              {checkingCdn ? 'Checking CDN…' : 'Re-check CDN Lockdown'}
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Upload Dropzone */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <label
              htmlFor="default-upload-category"
              className="font-display text-[11px] uppercase tracking-[0.18em] text-ksa-muted"
            >
              Default Plate Category
            </label>
            <select
              id="default-upload-category"
              value={defaultCategory}
              onChange={(event) => setDefaultCategory(event.target.value)}
              className="bg-ksa-black border border-ksa-border px-3 py-1.5 text-xs text-ksa-ivory focus:border-ksa-orange focus:outline-none"
            >
              {MEDIA_TYPES.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
          </div>
          <span className="text-[11px] text-ksa-muted">
            Images / Drawings up to 10 MB (JPG, PNG, WebP, AVIF) · Videos up to 100 MB (MP4, WebM, MOV)
          </span>
        </div>

        <div
          onDragOver={(event) => {
            event.preventDefault()
            setIsDragging(true)
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(event) => {
            event.preventDefault()
            setIsDragging(false)
            enqueueFiles(event.dataTransfer?.files)
          }}
          className={`border border-dashed p-6 sm:p-8 text-center transition-colors ${
            isDragging
              ? 'border-ksa-orange bg-ksa-orange/5'
              : 'border-ksa-border bg-ksa-black/45 hover:border-ksa-orange/60'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp,image/avif,video/mp4,video/webm,video/quicktime"
            aria-label="Upload project images or walkthrough videos"
            className="sr-only"
            onChange={(event) => {
              enqueueFiles(event.target.files)
              event.target.value = ''
            }}
          />

          <Upload className="w-6 h-6 text-ksa-orange mx-auto mb-3" aria-hidden="true" />
          <p className="font-display text-sm sm:text-base text-ksa-ivory">
            Drag &amp; drop architectural plates or videos here
          </p>
          <p className="mt-1 text-xs text-ksa-muted">
            Multiple files supported. Signed server upload parameters verify ownership before saving.
          </p>
          <button
            type="button"
            disabled={operationLocked || busyAction}
            onClick={() => fileInputRef.current?.click()}
            className="mt-4 ksa-btn-outline py-2 px-5 text-xs cursor-pointer disabled:opacity-45"
          >
            Select Files
          </button>
        </div>
      </div>

      {/* Upload Queue Progress */}
      {uploads.length > 0 ? (
        <div className="space-y-2.5" aria-label="Upload queue">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-xs uppercase tracking-[0.18em] text-ksa-muted">
              Upload Activity ({uploads.length})
            </h3>
            <button
              type="button"
              onClick={() =>
                setUploads((prev) =>
                  prev.filter((u) => u.status === 'uploading' || u.status === 'verifying')
                )
              }
              className="text-[11px] text-ksa-muted hover:text-ksa-ivory cursor-pointer"
            >
              Clear finished
            </button>
          </div>

          <div className="divide-y divide-ksa-border border border-ksa-border bg-ksa-black/60">
            {uploads.map((task) => (
              <div key={task.queueId} className="p-3.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <span className="text-ksa-ivory font-medium truncate block sm:inline">
                      {task.fileName}
                    </span>
                    <span className="text-ksa-muted sm:ml-2">
                      {task.mediaType} · {formatBytes(task.fileSize)}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {task.status === 'uploading' || task.status === 'verifying' ? (
                      <>
                        <span className="font-mono text-[11px] text-ksa-orange">
                          {task.status === 'verifying' ? 'Verifying…' : `${task.progress}%`}
                        </span>
                        {task.status === 'uploading' ? (
                          <button
                            type="button"
                            onClick={() => handleCancelUpload(task.queueId)}
                            aria-label={`Cancel upload for ${task.fileName}`}
                            className="p-1 border border-ksa-border text-ksa-muted hover:text-ksa-orange hover:border-ksa-orange cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        ) : null}
                      </>
                    ) : task.status === 'completed' ? (
                      <span className="text-ksa-ivory inline-flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5 text-ksa-orange" aria-hidden="true" />
                        <span>Verified</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={task.status === 'verifying'}
                        onClick={() => executeUploadTask(task)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 border border-ksa-orange text-ksa-orange hover:bg-ksa-orange hover:text-black disabled:opacity-50 font-display text-[10px] uppercase tracking-[0.14em] cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" aria-hidden="true" />
                        <span>{task.hasPendingVerification ? 'Retry Verification' : 'Retry'}</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="w-full h-1 bg-ksa-border overflow-hidden">
                  <div
                    className={`h-full transition-all duration-200 ${
                      task.status === 'error' || task.status === 'cancelled'
                        ? 'bg-ksa-muted'
                        : 'bg-ksa-orange'
                    }`}
                    style={{ width: `${task.progress}%` }}
                  />
                </div>

                {task.error ? (
                  <p role="alert" className="text-[11px] text-ksa-orange">
                    {task.error}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Registered Gallery Plates */}
      <div className="space-y-4">
        <div className="flex items-center justify-between border-b border-ksa-border pb-3">
          <h3 className="font-display text-xs uppercase tracking-[0.18em] text-ksa-ivory">
            Project Gallery Plates ({mediaList.length})
          </h3>
          {mediaList.length > 0 && !project.coverImage?.hasAsset ? (
            <span className="text-[11px] text-ksa-orange">
              Select an image plate below as cover before publishing.
            </span>
          ) : null}
        </div>

        {mediaList.length > 0 ? (
          <div className="space-y-4">
            {mediaList.map((item, idx) => (
              <MediaPlateRow
                key={`${item.id}-${item.type}-${item.alt || ''}-${item.caption || ''}`}
                item={item}
                index={idx}
                totalCount={mediaList.length}
                isCover={
                  activeCoverMediaId === item.id ||
                  (Boolean(project.coverImage?.cloudinaryPublicId) &&
                    project.coverImage.cloudinaryPublicId === item.cloudinaryPublicId)
                }
                signedUrls={signedDelivery?.mediaUrls?.[item.id]}
                busyAction={busyAction || operationLocked}
                onSetCover={handleSetCover}
                onMove={handleMove}
                onSaveMeta={handleSaveMeta}
                onReplaceFile={(targetItem, file) => enqueueFiles([file], targetItem)}
                onRequestDelete={(targetItem) => {
                  setDeleteMediaError('')
                  setDeleteTarget(targetItem)
                }}
              />
            ))}
          </div>
        ) : (
          <div className="border border-ksa-border bg-ksa-black/45 p-8 text-center space-y-2">
            <ImageIcon className="w-6 h-6 text-ksa-muted/60 mx-auto" aria-hidden="true" />
            <p className="font-display text-sm text-ksa-ivory">No media plates uploaded yet</p>
            <p className="text-xs text-ksa-muted max-w-md mx-auto">
              Upload architectural exteriors, interior studies, floor plans, drawings, or video
              walkthroughs above.
            </p>
          </div>
        )}
      </div>

      <DeleteMediaDialog
        media={deleteTarget}
        isCover={
          Boolean(deleteTarget) &&
          (activeCoverMediaId === deleteTarget.id ||
            (Boolean(project.coverImage?.cloudinaryPublicId) &&
              project.coverImage.cloudinaryPublicId === deleteTarget.cloudinaryPublicId))
        }
        isDeleting={isDeletingMedia}
        error={deleteMediaError}
        onCancel={() => {
          if (!isDeletingMedia) {
            setDeleteTarget(null)
            setDeleteMediaError('')
          }
        }}
        onConfirm={handleConfirmDeleteMedia}
      />

      <DraftProjectPreviewModal
        isOpen={previewOpen}
        project={project}
        signedDelivery={signedDelivery}
        onClose={() => setPreviewOpen(false)}
      />
    </section>
  )
}
