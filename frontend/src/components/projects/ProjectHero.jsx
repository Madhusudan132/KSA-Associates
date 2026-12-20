import { ArrowLeft } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import { buildCloudinarySrcSet, buildCloudinaryUrl } from '../../lib/cloudinaryMedia'

export default function ProjectHero({ project }) {
  const location = useLocation()
  if (!project) return null

  const coverUrl = typeof project.coverImage === 'string' ? project.coverImage : project.coverImage?.url
  const coverAlt =
    (typeof project.coverImage === 'object' ? project.coverImage?.alt : '') || project.title
  const coverWidth =
    (typeof project.coverImage === 'object' ? project.coverImage?.width : 0) || 1600
  const coverHeight =
    (typeof project.coverImage === 'object' ? project.coverImage?.height : 0) || 1000

  const devSearch =
    import.meta.env.DEV && location.search.includes('demoPortfolio=1') ? '?demoPortfolio=1' : ''

  return (
    <header className="pt-[104px] lg:pt-[124px] pb-12 sm:pb-16 border-b border-ksa-border bg-ksa-black">
      <div className="ksa-container">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-8 border-b border-ksa-border">
          <Link
            to={`/projects${devSearch}`}
            className="inline-flex items-center gap-2.5 font-display text-xs uppercase tracking-[0.18em] text-ksa-muted hover:text-ksa-orange transition-colors"
          >
            <ArrowLeft size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>Back to Projects</span>
          </Link>

          <div className="flex flex-wrap items-center gap-3">
            {project.sector && (
              <span className="font-display text-xs uppercase tracking-[0.2em] text-ksa-orange">
                {project.sector}
              </span>
            )}
            {project.projectStatus && (
              <span className="font-display text-[11px] uppercase tracking-[0.18em] text-ksa-ivory border border-ksa-border px-2.5 py-1 bg-ksa-surface">
                {project.projectStatus}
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
          <div className="mt-10 sm:mt-12 border border-ksa-border bg-ksa-surface overflow-hidden">
            <img
              src={buildCloudinaryUrl(coverUrl, { width: 1800 })}
              srcSet={buildCloudinarySrcSet(coverUrl, [800, 1280, 1800])}
              sizes="(min-width: 1440px) 1328px, 94vw"
              width={coverWidth}
              height={coverHeight}
              alt={coverAlt}
              loading="eager"
              fetchPriority="high"
              decoding="async"
              className="w-full h-auto max-h-[76vh] object-cover block"
            />
          </div>
        )}
      </div>
    </header>
  )
}
