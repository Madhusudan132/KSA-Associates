import { useEffect, useMemo, useRef, useState } from 'react'
import { Eye, Lock, X } from 'lucide-react'
import MediaLightbox from '../projects/MediaLightbox'
import ProjectGallery from '../projects/ProjectGallery'
import ProjectHero from '../projects/ProjectHero'
import ProjectMetadata from '../projects/ProjectMetadata'

export default function DraftProjectPreviewModal({
  isOpen,
  project,
  signedDelivery = null,
  onClose,
}) {
  const closeBtnRef = useRef(null)
  const [lightboxIndex, setLightboxIndex] = useState(-1)

  useEffect(() => {
    if (!isOpen) return undefined
    const raf = requestAnimationFrame(() => closeBtnRef.current?.focus())
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && lightboxIndex < 0) {
        event.preventDefault()
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      cancelAnimationFrame(raf)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [isOpen, lightboxIndex, onClose])

  const previewProject = useMemo(() => {
    if (!project) return null
    const mediaMap = signedDelivery?.mediaUrls || {}
    const coverOverride = signedDelivery?.coverUrls

    const resolvedCover = coverOverride
      ? {
          ...project.coverImage,
          url: coverOverride.fullUrl || coverOverride.url || project.coverImage?.url,
          thumbnailUrl:
            coverOverride.thumbnailUrl ||
            coverOverride.url ||
            project.coverImage?.thumbnailUrl,
        }
      : project.coverImage

    const resolvedMedia = (project.media || []).map((item) => {
      const signed = mediaMap[item.id]
      if (!signed) return item
      return {
        ...item,
        url: signed.fullUrl || signed.url || item.url,
        thumbnailUrl: signed.thumbnailUrl || signed.url || item.thumbnailUrl,
        posterUrl: signed.posterUrl || item.posterUrl || '',
      }
    })

    return {
      ...project,
      category: project.sector,
      coverImage: resolvedCover,
      media: resolvedMedia,
    }
  }, [project, signedDelivery])

  const lightboxItems = useMemo(
    () => (previewProject?.media || []).filter((item) => item.type !== 'Video'),
    [previewProject]
  )

  if (!isOpen || !previewProject) return null

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Studio preview: ${previewProject.title}`}
      className="fixed inset-0 z-[60] bg-ksa-black overflow-y-auto"
    >
      {/* Top Preview Banner */}
      <div className="sticky top-0 z-20 border-b border-ksa-orange/50 bg-ksa-black/95 backdrop-blur-sm px-4 sm:px-8 h-16 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          {previewProject.publicationStatus === 'Draft' ? (
            <Lock className="w-4 h-4 text-ksa-orange shrink-0" aria-hidden="true" />
          ) : (
            <Eye className="w-4 h-4 text-ksa-orange shrink-0" aria-hidden="true" />
          )}
          <div className="min-w-0">
            <p className="font-display text-xs uppercase tracking-[0.2em] text-ksa-orange truncate">
              {previewProject.publicationStatus === 'Draft'
                ? 'Authorized Draft Preview · Signed Private Media'
                : 'Published Portfolio Preview'}
            </p>
            <p className="text-[11px] text-ksa-muted truncate">
              {previewProject.publicationStatus === 'Draft'
                ? 'Only active administrators can view this preview. Draft records remain hidden from public routes.'
                : 'Matches live public detail layout and CDN media.'}
            </p>
          </div>
        </div>

        <button
          ref={closeBtnRef}
          type="button"
          onClick={() => {
            setLightboxIndex(-1)
            onClose()
          }}
          className="inline-flex items-center gap-2 px-4 py-2 border border-ksa-border text-ksa-ivory hover:border-ksa-orange hover:text-ksa-orange font-display text-xs uppercase tracking-[0.16em] cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" aria-hidden="true" />
          <span>Close Preview</span>
        </button>
      </div>

      {/* Rendered Editorial Project View */}
      <div className="[&_a[href^='/projects']]:pointer-events-none [&_a[href^='/projects']]:opacity-50">
        <ProjectHero project={previewProject} />
        <ProjectMetadata project={previewProject} />
        <ProjectGallery
          media={previewProject.media}
          lightboxItems={lightboxItems}
          onOpenLightbox={setLightboxIndex}
        />
      </div>

      <MediaLightbox
        items={lightboxItems}
        activeIndex={lightboxIndex}
        onClose={() => setLightboxIndex(-1)}
        onNavigate={setLightboxIndex}
      />
    </div>
  )
}
