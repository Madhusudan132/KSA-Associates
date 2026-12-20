import { Maximize2 } from 'lucide-react'
import { buildCloudinarySrcSet, buildCloudinaryUrl } from '../../lib/cloudinaryMedia'
import { TECHNICAL_MEDIA_TYPES } from '../../services/projectsService'
import ProjectVideo from './ProjectVideo'

export default function ProjectMedia({ media, onOpenLightbox, lightboxIndex = -1 }) {
  if (!media) return null

  if (media.type === 'Video') {
    return <ProjectVideo media={media} />
  }

  const isTechnical = TECHNICAL_MEDIA_TYPES.has(media.type)
  const ratio = media.width > 0 && media.height > 0 ? `${media.width} / ${media.height}` : '16 / 10'

  return (
    <figure className="group border border-ksa-border bg-ksa-black flex flex-col justify-between h-full">
      <button
        type="button"
        onClick={() => onOpenLightbox?.(lightboxIndex)}
        aria-label={`Inspect ${media.alt || media.type} in fullscreen viewer`}
        className={`relative block w-full text-left overflow-hidden focus-visible:outline-2 focus-visible:outline-ksa-orange cursor-zoom-in ${
          isTechnical ? 'bg-[#080808] p-4 sm:p-8' : 'bg-ksa-surface'
        }`}
      >
        <div
          style={{ aspectRatio: ratio }}
          className="w-full relative overflow-hidden flex items-center justify-center"
        >
          <img
            src={buildCloudinaryUrl(media.url, { width: 1600, technical: isTechnical })}
            srcSet={buildCloudinarySrcSet(media.url, [640, 1024, 1600], {
              technical: isTechnical,
            })}
            sizes="(min-width: 1024px) 62vw, 96vw"
            width={media.width}
            height={media.height}
            alt={media.alt}
            loading="lazy"
            decoding="async"
            className={`w-full h-full transition-transform duration-500 ease-out ${
              isTechnical
                ? 'object-contain group-hover:scale-[1.015]'
                : 'object-cover group-hover:scale-[1.025]'
            }`}
          />
        </div>

        <span
          aria-hidden="true"
          className="absolute top-3 right-3 inline-flex items-center justify-center w-9 h-9 bg-ksa-black/85 border border-ksa-border text-ksa-ivory opacity-85 group-hover:border-ksa-orange group-hover:text-ksa-orange transition-colors"
        >
          <Maximize2 size={14} strokeWidth={1.75} />
        </span>
      </button>

      {(media.caption || media.type) && (
        <figcaption className="px-4 py-3 border-t border-ksa-border flex flex-wrap items-center justify-between gap-2 text-xs text-ksa-muted">
          <span>{media.caption || media.alt}</span>
          <span className="font-display text-[10px] uppercase tracking-[0.2em] text-ksa-orange shrink-0">
            {media.type}
          </span>
        </figcaption>
      )}
    </figure>
  )
}
