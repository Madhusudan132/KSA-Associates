import { ArrowUpRight } from 'lucide-react'
import { Link } from 'react-router-dom'
import { siteConfig } from '../../config/siteConfig'
import {
  COMING_SOON_PLACEHOLDERS,
  getPublishedProjects,
} from '../../services/projectsService'
import SectionHeading from '../common/SectionHeading'
import ProjectGrid from '../projects/ProjectGrid'

export default function SelectedWorkSection({ projects = null }) {
  const allProjects = Array.isArray(projects) ? projects : getPublishedProjects()
  const featured = allProjects.filter((project) => project.featured)
  const displayProjects = (featured.length > 0 ? featured : allProjects).slice(0, 4)
  const { selectedWork } = siteConfig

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
            <Link to="/projects" className="ksa-btn-outline">
              <span>{selectedWork.viewAllLabel}</span>
              <ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" />
            </Link>
          }
        />

        <div className="mt-10 sm:mt-14">
          <ProjectGrid
            projects={displayProjects}
            placeholders={COMING_SOON_PLACEHOLDERS}
            promoteFirst={false}
          />
        </div>
      </div>
    </section>
  )
}
