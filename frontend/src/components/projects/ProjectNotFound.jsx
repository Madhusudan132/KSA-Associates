import { ArrowLeft } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'

export default function ProjectNotFound({ slug = '' }) {
  const location = useLocation()
  const devSearch =
    import.meta.env.DEV && location.search.includes('demoPortfolio=1') ? '?demoPortfolio=1' : ''

  return (
    <section
      aria-labelledby="project-not-found-heading"
      className="pt-[128px] lg:pt-[148px] pb-24 sm:pb-32 bg-ksa-black min-h-[72vh] flex items-center"
    >
      <div className="ksa-container">
        <div className="max-w-2xl border border-ksa-border bg-ksa-surface p-8 sm:p-12">
          <p className="ksa-eyebrow mb-4">404 — Portfolio Entry Unavailable</p>
          <h1
            id="project-not-found-heading"
            className="font-display text-3xl sm:text-4xl font-medium tracking-tight text-ksa-ivory"
          >
            This architectural study could not be found.
          </h1>
          <p className="mt-4 text-sm sm:text-base text-ksa-muted leading-relaxed">
            {slug
              ? `No published project record matches "${slug}". It may be unpublished or moved.`
              : 'No published project matches the requested route.'}
          </p>

          <div className="mt-8 pt-6 border-t border-ksa-border flex flex-wrap gap-4">
            <Link to={`/projects${devSearch}`} className="ksa-btn-primary">
              <ArrowLeft size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>All Projects</span>
            </Link>
            <Link to="/" className="ksa-btn-outline">
              <span>Return Home</span>
            </Link>
          </div>
        </div>
      </div>
    </section>
  )
}
