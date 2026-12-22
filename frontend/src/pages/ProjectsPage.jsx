import { useSearchParams } from 'react-router-dom'
import SectionHeading from '../components/common/SectionHeading'
import ProjectEmptyState from '../components/projects/ProjectEmptyState'
import ProjectFilters from '../components/projects/ProjectFilters'
import ProjectGrid from '../components/projects/ProjectGrid'
import { siteConfig } from '../config/siteConfig'
import { useDocumentMetadata } from '../lib/seo'
import {
  COMING_SOON_PLACEHOLDERS,
  getPublishedProjects,
} from '../services/projectsService'

const VALID_SECTORS = new Set(['all', 'residential', 'interior design'])

export default function ProjectsPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const rawSector = (searchParams.get('sector') || 'all').toLowerCase()
  const activeSector = VALID_SECTORS.has(rawSector) ? rawSector : 'all'

  useDocumentMetadata({
    title: `Selected Work | ${siteConfig.brand.name} (${siteConfig.brand.shortName})`,
    description: siteConfig.selectedWork.subtitle,
    path: '/projects',
  })

  const handleSectorChange = (sectorId) => {
    const next = new URLSearchParams(searchParams)
    if (!sectorId || sectorId === 'all') {
      next.delete('sector')
    } else {
      next.set('sector', sectorId)
    }
    setSearchParams(next, { replace: true })
  }

  const allProjects = getPublishedProjects()
  const visibleProjects =
    activeSector === 'all'
      ? allProjects
      : allProjects.filter(
          (project) => (project.category || project.sector).toLowerCase() === activeSector
        )

  const showPlaceholders = activeSector === 'all'

  return (
    <section
      aria-labelledby="all-projects-heading"
      className="pt-[116px] lg:pt-[136px] pb-24 sm:pb-32 bg-ksa-black min-h-[78vh]"
    >
      <div className="ksa-container">
        <SectionHeading
          eyebrow="01 — Portfolio"
          headingId="all-projects-heading"
          headingAs="h1"
          title="Selected Work"
          description={siteConfig.selectedWork.subtitle}
        />

        {allProjects.length >= 2 && (
          <div className="mt-8 sm:mt-10 flex flex-wrap items-center justify-between gap-4">
            <ProjectFilters
              activeSector={activeSector}
              totalCount={allProjects.length}
              onChangeSector={handleSectorChange}
            />
            <span className="font-display text-[11px] uppercase tracking-[0.2em] text-ksa-muted">
              {visibleProjects.length} {visibleProjects.length === 1 ? 'Commission' : 'Commissions'}
            </span>
          </div>
        )}

        <div className="mt-10 sm:mt-12">
          {visibleProjects.length > 0 || showPlaceholders ? (
            <ProjectGrid
              projects={visibleProjects}
              placeholders={showPlaceholders ? COMING_SOON_PLACEHOLDERS : []}
              promoteFirst={false}
            />
          ) : (
            <ProjectEmptyState
              context="projects"
              activeSector={activeSector}
              onResetFilter={() => handleSectorChange('all')}
            />
          )}
        </div>
      </div>
    </section>
  )
}
