import { useEffect, useRef } from 'react'
import { AlertCircle, Loader2, Trash2, X } from 'lucide-react'

export default function DeleteMediaDialog({
  media,
  isCover = false,
  isDeleting = false,
  error = '',
  onCancel,
  onConfirm,
}) {
  const dialogRef = useRef(null)
  const cancelBtnRef = useRef(null)
  const previousFocusRef = useRef(null)

  useEffect(() => {
    if (!media) return undefined

    previousFocusRef.current = document.activeElement
    const raf = requestAnimationFrame(() => {
      cancelBtnRef.current?.focus()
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
            'button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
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
      cancelAnimationFrame(raf)
      document.removeEventListener('keydown', onKeyDown)
      if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
        previousFocusRef.current.focus()
      }
    }
  }, [isDeleting, media, onCancel])

  if (!media) return null

  const label = media.caption || media.alt || media.type || 'this media asset'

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
        aria-labelledby="delete-media-title"
        aria-describedby="delete-media-desc"
        className="w-full max-w-md border border-ksa-border bg-ksa-surface p-5 sm:p-7 space-y-5"
      >
        <div className="flex items-start justify-between gap-4 border-b border-ksa-border pb-4">
          <div className="space-y-1">
            <p className="ksa-eyebrow">Permanent Asset Removal</p>
            <h2 id="delete-media-title" className="font-display text-xl text-ksa-ivory">
              Delete Media Plate?
            </h2>
          </div>

          <button
            type="button"
            onClick={onCancel}
            disabled={isDeleting}
            aria-label="Close delete media dialog"
            className="p-1.5 border border-transparent text-ksa-muted hover:text-ksa-ivory hover:border-ksa-border transition-colors cursor-pointer disabled:opacity-50"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div id="delete-media-desc" className="space-y-3 text-sm text-ksa-muted leading-relaxed">
          <p>
            This will permanently delete <span className="text-ksa-ivory font-medium">{label}</span>{' '}
            from both the project gallery and Cloudinary storage.
          </p>
          {isCover ? (
            <p className="text-xs border border-ksa-orange/50 bg-ksa-black/60 px-3.5 py-2.5 text-ksa-orange">
              This asset is currently selected as the project cover image. Deleting it will clear
              the cover image until another still plate is selected.
            </p>
          ) : null}
        </div>

        {error ? (
          <div
            role="alert"
            className="border border-ksa-orange/70 bg-ksa-black/80 p-3.5 text-xs text-ksa-ivory flex items-start gap-2.5"
          >
            <AlertCircle className="w-4 h-4 text-ksa-orange shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </div>
        ) : null}

        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-3 pt-2 border-t border-ksa-border">
          <button
            ref={cancelBtnRef}
            type="button"
            onClick={onCancel}
            disabled={isDeleting}
            className="ksa-btn-outline cursor-pointer disabled:opacity-50 justify-center"
          >
            Cancel
          </button>

          <button
            type="button"
            onClick={() => onConfirm(media)}
            disabled={isDeleting}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-ksa-orange text-black font-display text-xs uppercase tracking-[0.16em] font-medium hover:bg-ksa-ivory transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {isDeleting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                <span>Deleting Asset…</span>
              </>
            ) : (
              <>
                <Trash2 className="w-4 h-4" aria-hidden="true" />
                <span>Delete Media</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  )
}
