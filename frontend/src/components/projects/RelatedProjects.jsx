import { ArrowUpRight } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import ProjectGrid from './ProjectGrid'

export default function RelatedProjects({ projects = [] }) {
  const location = useLocation()
  if (!Array.isArray(projects) || projects.length === 0) {
    return null
  }

  const devSearch =
    import.meta.env.DEV && location.search.includes('demoPortfolio=1') ? '?demoPortfolio=1' : ''

  return (
    <section
      aria-labelledby="related-projects-heading"
      className="py-16 sm:py-24 border-b border-ksa-border bg-ksa-black"
    >
      <div className="ksa-container">
        <div className="pb-8 sm:pb-10 border-b border-ksa-border flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="ksa-eyebrow mb-3">Continue Exploring</p>
            <h2
              id="related-projects-heading"
              className="font-display text-2xl sm:text-4xl font-medium tracking-tight text-ksa-ivory"
            >
              Related Commissions
            </h2>
          </div>

          <Link to={`/projects${devSearch}`} className="ksa-btn-outline">
            <span>All Projects</span>
            <ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" />
          </Link>
        </div>

        <div className="mt-10 sm:mt-12">
          <ProjectGrid projects={projects} promoteFirst={false} />
        </div>
      </div>
    </section>
  )
}
