import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react'
import { useSmoothScroll } from '../../hooks/useSmoothScroll'
import { TECHNICAL_MEDIA_TYPES } from '../../services/projectsService'

const ZOOM_STEPS = [1, 1.5, 2.25]

export default function MediaLightbox({ items = [], activeIndex = -1, onClose, onNavigate }) {
  const isOpen = activeIndex >= 0 && activeIndex < items.length
  const currentItem = isOpen ? items[activeIndex] : null

  const dialogRef = useRef(null)
  const closeBtnRef = useRef(null)
  const previousFocusRef = useRef(null)
  const touchStartXRef = useRef(null)

  const [zoomIdx, setZoomIdx] = useState(0)
  const { lockScroll, unlockScroll } = useSmoothScroll()

  const canGoPrev = activeIndex > 0
  const canGoNext = items.length > 0 && activeIndex < items.length - 1

  const goPrev = useCallback(() => {
    if (!canGoPrev) return
    setZoomIdx(0)
    onNavigate(activeIndex - 1)
  }, [activeIndex, canGoPrev, onNavigate])

  const goNext = useCallback(() => {
    if (!canGoNext) return
    setZoomIdx(0)
    onNavigate(activeIndex + 1)
  }, [activeIndex, canGoNext, onNavigate])

  const handleClose = useCallback(() => {
    setZoomIdx(0)
    onClose()
  }, [onClose])

  // Lock background Lenis/document scroll and pause any playing videos while open
  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return undefined

    previousFocusRef.current = document.activeElement
    lockScroll()

    document.querySelectorAll('video').forEach((video) => {
      if (!video.paused) video.pause()
    })

    const rafId = requestAnimationFrame(() => {
      closeBtnRef.current?.focus()
    })

    return () => {
      cancelAnimationFrame(rafId)
      unlockScroll()
      if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
        previousFocusRef.current.focus()
      }
    }
  }, [isOpen, lockScroll, unlockScroll])

  // Keyboard navigation + focus trap inside dialog
  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return undefined

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        handleClose()
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        goPrev()
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        goNext()
      } else if (event.key === 'Tab' && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll(
            'button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => el.getClientRects().length > 0)
        if (focusables.length === 0) return
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        if (!dialogRef.current.contains(document.activeElement)) {
          event.preventDefault()
          first.focus()
        } else if (event.shiftKey && document.activeElement === first) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault()
          first.focus()
        }
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [goNext, goPrev, handleClose, isOpen])

  if (!isOpen || !currentItem) {
    return null
  }

  const zoomScale = ZOOM_STEPS[zoomIdx]
  const isTechnical = TECHNICAL_MEDIA_TYPES.has(currentItem.type)
  const counterLabel = `${String(activeIndex + 1).padStart(2, '0')} / ${String(items.length).padStart(2, '0')}`

  const handleTouchStart = (event) => {
    if (zoomScale > 1) return
    touchStartXRef.current = event.changedTouches[0]?.clientX ?? null
  }

  const handleTouchEnd = (event) => {
    if (zoomScale > 1 || touchStartXRef.current == null) return
    const endX = event.changedTouches[0]?.clientX
    if (typeof endX !== 'number') return
    const deltaX = endX - touchStartXRef.current
    touchStartXRef.current = null
    if (Math.abs(deltaX) > 45) {
      if (deltaX < 0) goNext()
      else goPrev()
    }
  }

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={`Fullscreen viewer: ${currentItem.alt || currentItem.type}`}
      className="ksa-lightbox-enter fixed inset-0 z-[70] bg-black flex flex-col justify-between select-none"
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      {/* Top Toolbar */}
      <div className="px-4 sm:px-8 h-16 border-b border-ksa-border flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-4 min-w-0">
          <span className="font-display text-xs tracking-[0.22em] text-ksa-orange shrink-0">
            {counterLabel}
          </span>
          <span className="font-display text-[11px] uppercase tracking-[0.18em] text-ksa-muted truncate">
            {currentItem.type}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setZoomIdx((z) => Math.max(0, z - 1))}
            disabled={zoomIdx === 0}
            aria-label="Zoom out"
            className="w-9 h-9 inline-flex items-center justify-center border border-ksa-border text-ksa-ivory hover:border-ksa-orange disabled:opacity-35 cursor-pointer disabled:cursor-default"
          >
            <ZoomOut size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setZoomIdx((z) => Math.min(ZOOM_STEPS.length - 1, z + 1))}
            disabled={zoomIdx === ZOOM_STEPS.length - 1}
            aria-label="Zoom in"
            className="w-9 h-9 inline-flex items-center justify-center border border-ksa-border text-ksa-ivory hover:border-ksa-orange disabled:opacity-35 cursor-pointer disabled:cursor-default"
          >
            <ZoomIn size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
          {zoomIdx > 0 && (
            <button
              type="button"
              onClick={() => setZoomIdx(0)}
              aria-label="Reset zoom"
              className="w-9 h-9 inline-flex items-center justify-center border border-ksa-border text-ksa-ivory hover:border-ksa-orange cursor-pointer"
            >
              <RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
          )}
          <button
            ref={closeBtnRef}
            type="button"
            onClick={handleClose}
            aria-label="Close fullscreen viewer"
            className="ml-2 w-10 h-10 inline-flex items-center justify-center border border-ksa-border text-ksa-ivory hover:border-ksa-orange hover:text-ksa-orange transition-colors cursor-pointer"
          >
            <X size={18} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Main Viewport Stage */}
      <div className="relative flex-1 min-h-0 flex items-center justify-center overflow-auto p-4 sm:p-10">
        {items.length > 1 && (
          <button
            type="button"
            onClick={goPrev}
            disabled={!canGoPrev}
            aria-label="Previous plate"
            className="hidden sm:inline-flex fixed left-4 lg:left-7 top-1/2 -translate-y-1/2 z-10 w-11 h-11 items-center justify-center bg-ksa-black/90 border border-ksa-border text-ksa-ivory hover:border-ksa-orange hover:text-ksa-orange transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:border-ksa-border disabled:hover:text-ksa-ivory"
          >
            <ChevronLeft size={20} strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}

        <div
          className={`flex items-center justify-center transition-transform duration-200 origin-center ${
            isTechnical ? 'bg-[#080808] border border-ksa-border p-3 sm:p-6' : ''
          }`}
          style={{ transform: `scale(${zoomScale})` }}
        >
          <img
            key={currentItem.id || currentItem.url}
            src={currentItem.url}
            width={currentItem.width}
            height={currentItem.height}
            alt={currentItem.alt}
            loading="lazy"
            decoding="async"
            className="ksa-lightbox-enter max-h-[74vh] max-w-[90vw] sm:max-w-[80vw] w-auto h-auto object-contain block"
          />
        </div>

        {items.length > 1 && (
          <button
            type="button"
            onClick={goNext}
            disabled={!canGoNext}
            aria-label="Next plate"
            className="hidden sm:inline-flex fixed right-4 lg:right-7 top-1/2 -translate-y-1/2 z-10 w-11 h-11 items-center justify-center bg-ksa-black/90 border border-ksa-border text-ksa-ivory hover:border-ksa-orange hover:text-ksa-orange transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:border-ksa-border disabled:hover:text-ksa-ivory"
          >
            <ChevronRight size={20} strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Bottom Caption & Mobile Stepper */}
      <div className="px-4 sm:px-8 py-4 border-t border-ksa-border flex items-center justify-between gap-4 shrink-0">
        <p className="text-xs sm:text-sm text-ksa-muted truncate">
          {currentItem.caption || currentItem.alt}
        </p>

        {items.length > 1 && (
          <div className="flex sm:hidden items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={goPrev}
              disabled={!canGoPrev}
              aria-label="Previous plate"
              className="w-9 h-9 inline-flex items-center justify-center border border-ksa-border text-ksa-ivory cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
            >
              <ChevronLeft size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={goNext}
              disabled={!canGoNext}
              aria-label="Next plate"
              className="w-9 h-9 inline-flex items-center justify-center border border-ksa-border text-ksa-ivory cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
            >
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
