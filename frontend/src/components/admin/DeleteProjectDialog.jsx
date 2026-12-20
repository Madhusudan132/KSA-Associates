import { useEffect, useRef } from 'react'
import { AlertCircle, Loader2, Trash2, X } from 'lucide-react'

export default function DeleteProjectDialog({
  project,
  isOpen,
  isDeleting,
  error,
  onCancel,
  onConfirm,
}) {
  const dialogRef = useRef(null)
  const cancelButtonRef = useRef(null)
  const previousFocusRef = useRef(null)

  useEffect(() => {
    if (!isOpen) return undefined

    previousFocusRef.current = document.activeElement
    const focusTimer = requestAnimationFrame(() => {
      cancelButtonRef.current?.focus()
    })

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        if (!isDeleting) {
          event.preventDefault()
          onCancel()
        }
        return
      }

      if (event.key === 'Tab' && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        )
        if (focusable.length === 0) return

        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault()
          first.focus()
        }
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => {
      cancelAnimationFrame(focusTimer)
      document.removeEventListener('keydown', onKeyDown)
      if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
        previousFocusRef.current.focus()
      }
    }
  }, [isDeleting, isOpen, onCancel])

  if (!isOpen || !project) return null

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isDeleting) {
          onCancel()
        }
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-project-title"
        aria-describedby="delete-project-desc"
        className="w-full max-w-md border border-ksa-border bg-ksa-surface p-5 sm:p-7 space-y-5"
      >
        <div className="flex items-start justify-between gap-4 border-b border-ksa-border pb-4">
          <div className="space-y-1">
            <p className="ksa-eyebrow">Permanent Action</p>
            <h2
              id="delete-project-title"
              className="font-display text-xl sm:text-2xl text-ksa-ivory tracking-tight"
            >
              Delete Draft Project?
            </h2>
          </div>

          <button
            type="button"
            onClick={onCancel}
            disabled={isDeleting}
            aria-label="Close confirmation dialog"
            className="p-1.5 border border-transparent text-ksa-muted hover:text-ksa-ivory hover:border-ksa-border transition-colors cursor-pointer disabled:opacity-50"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div id="delete-project-desc" className="space-y-3 text-sm text-ksa-muted leading-relaxed">
          <p>
            You are about to permanently delete{' '}
            <span className="text-ksa-ivory font-medium break-words">{project.title}</span>. This
            action cannot be undone.
          </p>
          <p className="text-xs border border-ksa-border bg-ksa-black/60 px-3.5 py-2.5 text-ksa-muted">
            {project.deletionEligibility?.eligible
              ? 'Verified eligible: Draft record with empty cover metadata ({}), 0 media plates, and 0 linked client inquiries.'
              : `Draft record with ${project.mediaCount ?? 0} attached media plate(s) and 0 client inquiries. Deleting this draft will also permanently remove all associated Cloudinary assets.`}
          </p>
        </div>

        {error ? (
          <div
            role="alert"
            className="border border-ksa-orange/70 bg-ksa-black/80 p-3.5 text-xs sm:text-sm text-ksa-ivory flex items-start gap-2.5"
          >
            <AlertCircle className="w-4 h-4 text-ksa-orange shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </div>
        ) : null}

        <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-3 pt-2 border-t border-ksa-border">
          <button
            ref={cancelButtonRef}
            type="button"
            onClick={onCancel}
            disabled={isDeleting}
            className="ksa-btn-outline w-full sm:w-auto justify-center cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>

          <button
            type="button"
            onClick={() => {
              if (!isDeleting) {
                onConfirm(project)
              }
            }}
            disabled={isDeleting}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 border border-ksa-orange bg-ksa-orange text-black font-display text-xs font-semibold uppercase tracking-[0.16em] hover:bg-ksa-ivory hover:border-ksa-ivory transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {isDeleting ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                <span>Deleting…</span>
              </>
            ) : (
              <>
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Delete Project</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  )
}
