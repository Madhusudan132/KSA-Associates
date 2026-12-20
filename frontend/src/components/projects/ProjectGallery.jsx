import { TECHNICAL_MEDIA_TYPES } from '../../services/projectsService'
import ProjectMedia from './ProjectMedia'

function isWidePlate(media) {
  if (!media) return false
  if (media.type === 'Video' || TECHNICAL_MEDIA_TYPES.has(media.type)) return true
  if (media.width > 0 && media.height > 0 && media.width / media.height >= 1.8) return true
  return false
}

export default function ProjectGallery({ media = [], lightboxItems = [], onOpenLightbox }) {
  if (!Array.isArray(media) || media.length === 0) {
    return null
  }

  return (
    <section
      aria-labelledby="project-gallery-heading"
      className="py-16 sm:py-24 border-b border-ksa-border bg-ksa-surface"
    >
      <div className="ksa-container">
        <div className="pb-8 sm:pb-10 border-b border-ksa-border flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="ksa-eyebrow mb-3">Visual Documentation</p>
            <h2
              id="project-gallery-heading"
              className="font-display text-2xl sm:text-4xl font-medium tracking-tight text-ksa-ivory"
            >
              Gallery &amp; Drawings
            </h2>
          </div>

          <p className="font-display text-[11px] uppercase tracking-[0.2em] text-ksa-muted">
            Select any plate to inspect fullscreen
          </p>
        </div>

        <div className="mt-10 sm:mt-12 grid grid-cols-1 lg:grid-cols-2 gap-6 sm:gap-8 items-start">
          {media.map((item) => {
            const lightboxIndex = lightboxItems.findIndex((entry) => entry.id === item.id)
            const wide = isWidePlate(item)
            return (
              <div key={item.id} className={wide ? 'lg:col-span-2' : 'lg:col-span-1'}>
                <ProjectMedia
                  media={item}
                  lightboxIndex={lightboxIndex}
                  onOpenLightbox={onOpenLightbox}
                />
              </div>
            )
          })}
        </div>
      </div>
    </section>
  )
}
