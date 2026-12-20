import { useEffect, useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import { siteConfig } from '../../config/siteConfig'
import { fetchFeaturedPublishedProjects } from '../../services/projectsService'
import SectionHeading from '../common/SectionHeading'
import ProjectEmptyState from '../projects/ProjectEmptyState'
import ProjectGrid from '../projects/ProjectGrid'

export default function SelectedWorkSection({ projects = null }) {
  const location = useLocation()
  const [featuredProjects, setFeaturedProjects] = useState([])
  const [loaded, setLoaded] = useState(Array.isArray(projects))

  useEffect(() => {
    let active = true
    if (Array.isArray(projects)) {
      return undefined
    }

    fetchFeaturedPublishedProjects({ limit: 4 })
      .then((items) => {
        if (active) {
          setFeaturedProjects(items)
          setLoaded(true)
        }
      })
      .catch(() => {
        if (active) {
          setFeaturedProjects([])
          setLoaded(true)
        }
      })

    return () => {
      active = false
    }
  }, [projects])

  const displayProjects = Array.isArray(projects) ? projects : featuredProjects
  const hasProjects = displayProjects.length > 0
  const { selectedWork } = siteConfig
  const devSearch =
    import.meta.env.DEV && location.search.includes('demoPortfolio=1') ? '?demoPortfolio=1' : ''

  return (
    <section
      id="work"
      aria-labelledby="selected-work-heading"
      className="ksa-section-anchor py-20 sm:py-28 lg:py-32 border-b border-ksa-border bg-ksa-black"
    >
      <div className="ksa-container">
        <SectionHeading
          eyebrow={selectedWork.eyebrow}
          headingId="selected-work-heading"
          title={selectedWork.title}
          description={selectedWork.subtitle}
          aside={
            hasProjects ? (
              <Link to={`/projects${devSearch}`} className="ksa-btn-outline">
                <span>{selectedWork.viewAllLabel}</span>
                <ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" />
              </Link>
            ) : null
          }
        />

        <div className="mt-10 sm:mt-14">
          {!loaded ? (
            <div className="border border-ksa-border bg-ksa-black h-64 animate-pulse" />
          ) : hasProjects ? (
            <ProjectGrid projects={displayProjects} promoteFirst />
          ) : (
            <ProjectEmptyState context="home" />
          )}
        </div>
      </div>
    </section>
  )
}
