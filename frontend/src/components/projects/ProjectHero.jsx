import { ArrowLeft, Maximize2 } from 'lucide-react'
import { Link } from 'react-router-dom'

export default function ProjectHero({ project, onOpenLightbox = null }) {
  if (!project) return null

  const coverUrl = typeof project.coverImage === 'string' ? project.coverImage : project.coverImage?.url
  const coverAlt =
    (typeof project.coverImage === 'object' ? project.coverImage?.alt : '') || project.title
  const coverWidth =
    (typeof project.coverImage === 'object' ? project.coverImage?.width : 0) || 1600
  const coverHeight =
    (typeof project.coverImage === 'object' ? project.coverImage?.height : 0) || 1000
  const isPortrait = coverHeight > coverWidth

  return (
    <header className="pt-[104px] lg:pt-[124px] pb-12 sm:pb-16 border-b border-ksa-border bg-ksa-black">
      <div className="ksa-container">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-8 border-b border-ksa-border">
          <Link
            to="/projects"
            className="inline-flex items-center gap-2.5 font-display text-xs uppercase tracking-[0.18em] text-ksa-muted hover:text-ksa-orange transition-colors"
          >
            <ArrowLeft size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>Back to Projects</span>
          </Link>

          <div className="flex flex-wrap items-center gap-3">
            {project.type && (
              <span className="font-display text-xs uppercase tracking-[0.2em] text-ksa-orange">
                {project.type}
              </span>
            )}
            {project.category && (
              <span className="font-display text-[11px] uppercase tracking-[0.18em] text-ksa-ivory border border-ksa-border px-2.5 py-1 bg-ksa-surface">
                {project.category}
              </span>
            )}
          </div>
        </div>

        <div className="pt-8 sm:pt-10 grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-10 items-end">
          <div className="lg:col-span-8">
            <h1 className="font-display text-3xl sm:text-5xl lg:text-6xl font-medium tracking-[-0.03em] leading-[1.04] text-ksa-ivory">
              {project.title}
            </h1>
          </div>

          {(project.location || project.year) && (
            <div className="lg:col-span-4 lg:justify-self-end flex flex-wrap gap-6 text-xs font-display uppercase tracking-[0.2em] text-ksa-muted">
              {project.location && (
                <div>
                  <span className="block text-[10px] text-ksa-muted/70 mb-1">Location</span>
                  <span className="text-ksa-ivory">{project.location}</span>
                </div>
              )}
              {project.year && (
                <div>
                  <span className="block text-[10px] text-ksa-muted/70 mb-1">Year</span>
                  <span className="text-ksa-ivory">{project.year}</span>
                </div>
              )}
            </div>
          )}
        </div>

        {coverUrl && (
          <div className="mt-10 sm:mt-12 flex justify-center">
            <div className="w-fit max-w-full border border-ksa-border bg-ksa-surface overflow-hidden">
              {typeof onOpenLightbox === 'function' ? (
                <button
                  type="button"
                  onClick={() => onOpenLightbox(0)}
                  aria-label={`Inspect ${coverAlt} in fullscreen viewer`}
                  className="group relative block cursor-zoom-in focus-visible:outline-2 focus-visible:outline-ksa-orange"
                >
                  <img
                    src={coverUrl}
                    width={coverWidth}
                    height={coverHeight}
                    alt={coverAlt}
                    loading="eager"
                    fetchPriority="high"
                    decoding="async"
                    className={
                      isPortrait
                        ? 'ksa-hero-img-enter block w-auto h-auto max-w-[min(100%,560px)] max-h-[75vh] object-contain'
                        : 'ksa-hero-img-enter block w-auto h-auto max-w-full lg:max-w-[1200px] max-h-[60vh] md:max-h-[65vh] lg:max-h-[70vh] object-contain'
                    }
                  />
                  <span
                    aria-hidden="true"
                    className="absolute top-3 right-3 inline-flex items-center justify-center w-9 h-9 bg-ksa-black/85 border border-ksa-border text-ksa-ivory opacity-85 group-hover:border-ksa-orange group-hover:text-ksa-orange transition-colors"
                  >
                    <Maximize2 size={14} strokeWidth={1.75} />
                  </span>
                </button>
              ) : (
                <img
                  src={coverUrl}
                  width={coverWidth}
                  height={coverHeight}
                  alt={coverAlt}
                  loading="eager"
                  fetchPriority="high"
                  decoding="async"
                  className={
                    isPortrait
                      ? 'ksa-hero-img-enter block w-auto h-auto max-w-[min(100%,560px)] max-h-[75vh] object-contain'
                      : 'ksa-hero-img-enter block w-auto h-auto max-w-full lg:max-w-[1200px] max-h-[60vh] md:max-h-[65vh] lg:max-h-[70vh] object-contain'
                  }
                />
              )}
            </div>
          </div>
        )}
      </div>
    </header>
  )
}
