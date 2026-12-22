import { ArrowUpRight } from 'lucide-react'
import { Link } from 'react-router-dom'
import { siteConfig } from '../../config/siteConfig'

export default function ProjectCard({ project, featured = false }) {
  if (!project) return null

  const coverUrl = typeof project.coverImage === 'string' ? project.coverImage : project.coverImage?.url
  const coverAlt =
    (typeof project.coverImage === 'object' ? project.coverImage?.alt : '') || project.title
  const coverWidth =
    (typeof project.coverImage === 'object' ? project.coverImage?.width : 0) || 1600
  const coverHeight =
    (typeof project.coverImage === 'object' ? project.coverImage?.height : 0) || 1000
  const coverObjectPosition =
    (typeof project.coverImage === 'object' ? project.coverImage?.objectPosition : '') ||
    'center center'

  const projectTypeLabel = project.type || project.category || project.sector
  const metaParts = [projectTypeLabel, project.location].filter(Boolean)
  const targetTo = `/projects/${project.slug}`

  return (
    <article
      data-reveal-item=""
      className={`group border border-ksa-border bg-ksa-black flex flex-col justify-between transition-colors duration-300 [@media(hover:hover)]:hover:border-ksa-muted/60 ${
        featured ? 'lg:col-span-2 lg:grid lg:grid-cols-12' : ''
      }`}
    >
      <Link
        to={targetTo}
        aria-label={`${project.title} — ${siteConfig.selectedWork.viewProjectLabel}`}
        className={`block overflow-hidden bg-ksa-surface border-b border-ksa-border ${
          featured ? 'lg:col-span-7 lg:border-b-0 lg:border-r' : ''
        }`}
      >
        <div className={featured ? 'aspect-[16/10] w-full h-full' : 'aspect-[4/3] w-full'}>
          {coverUrl ? (
            <img
              src={coverUrl}
              width={coverWidth}
              height={coverHeight}
              alt={coverAlt}
              loading={featured ? 'eager' : 'lazy'}
              decoding={featured ? 'sync' : 'async'}
              style={{ objectPosition: coverObjectPosition }}
              className="w-full h-full object-cover transition-transform duration-[420ms] ease-out [@media(hover:hover)]:group-hover:scale-[1.045] motion-reduce:transition-none motion-reduce:group-hover:scale-100"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center p-8 text-center">
              <span className="font-display text-xs uppercase tracking-[0.22em] text-ksa-muted">
                Documentation Pending
              </span>
            </div>
          )}
        </div>
      </Link>

      <div
        className={`p-6 sm:p-8 flex flex-col justify-between gap-6 ${
          featured ? 'lg:col-span-5 lg:p-10' : ''
        }`}
      >
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            {metaParts.length > 0 && (
              <p className="font-display text-[11px] uppercase tracking-[0.2em] text-ksa-orange">
                {metaParts.join(' · ')}
              </p>
            )}
            {project.projectStatus && (
              <span className="font-display text-[10px] uppercase tracking-[0.18em] text-ksa-muted border border-ksa-border px-2 py-0.5">
                {project.projectStatus}
              </span>
            )}
          </div>

          <h3
            className={`mt-3 font-display font-medium tracking-tight text-ksa-ivory ${
              featured ? 'text-2xl sm:text-3xl' : 'text-xl sm:text-2xl'
            }`}
          >
            <Link to={targetTo} className="ksa-title-underline hover:text-ksa-orange">
              {project.title}
            </Link>
          </h3>

          {project.shortDescription && (
            <p className="mt-3 text-sm text-ksa-muted leading-relaxed">
              {project.shortDescription}
            </p>
          )}
        </div>

        <div className="pt-4 border-t border-ksa-border flex items-center justify-between">
          <Link
            to={targetTo}
            className="inline-flex items-center gap-2 font-display text-xs uppercase tracking-[0.18em] text-ksa-ivory transition-colors duration-300 group-hover:text-ksa-orange"
          >
            <span>{siteConfig.selectedWork.viewProjectLabel}</span>
            <ArrowUpRight
              size={14}
              strokeWidth={1.75}
              aria-hidden="true"
              className="transition-transform duration-300 ease-out [@media(hover:hover)]:group-hover:translate-x-[3px] [@media(hover:hover)]:group-hover:-translate-y-[3px] motion-reduce:transition-none"
            />
          </Link>
        </div>
      </div>
    </article>
  )
}
