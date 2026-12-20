import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import SectionHeading from '../components/common/SectionHeading'
import ProjectEmptyState from '../components/projects/ProjectEmptyState'
import ProjectFilters from '../components/projects/ProjectFilters'
import ProjectGrid from '../components/projects/ProjectGrid'
import { siteConfig } from '../config/siteConfig'
import { useDocumentMetadata } from '../lib/seo'
import { fetchPublishedProjects } from '../services/projectsService'

const VALID_SECTORS = new Set(['all', 'residential', 'commercial'])

export default function ProjectsPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const rawSector = (searchParams.get('sector') || 'all').toLowerCase()
  const activeSector = VALID_SECTORS.has(rawSector) ? rawSector : 'all'

  const [reloadToken, setReloadToken] = useState(0)
  const [state, setState] = useState({
    status: 'loading',
    items: [],
    error: null,
  })

  useDocumentMetadata({
    title: `Selected Work | ${siteConfig.brand.name} (${siteConfig.brand.shortName})`,
    description: siteConfig.selectedWork.subtitle,
    path: '/projects',
  })

  useEffect(() => {
    let active = true

    fetchPublishedProjects()
      .then((items) => {
        if (active) {
          setState({ status: 'ready', items, error: null })
        }
      })
      .catch((err) => {
        if (active) {
          setState({
            status: 'error',
            items: [],
            error: err instanceof Error ? err.message : 'Unable to load architectural projects.',
          })
        }
      })

    return () => {
      active = false
    }
  }, [reloadToken])

  const handleSectorChange = (sectorId) => {
    const next = new URLSearchParams(searchParams)
    if (!sectorId || sectorId === 'all') {
      next.delete('sector')
    } else {
      next.set('sector', sectorId)
    }
    setSearchParams(next, { replace: true })
  }

  const loading = state.status === 'loading'
  const error = state.status === 'error' ? state.error : null
  const allProjects = state.items

  const visibleProjects =
    activeSector === 'all'
      ? allProjects
      : allProjects.filter((project) => project.sector.toLowerCase() === activeSector)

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

        {!loading && !error && allProjects.length >= 2 && (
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
          {loading ? (
            <div
              role="status"
              aria-live="polite"
              className="grid grid-cols-1 lg:grid-cols-2 gap-6 sm:gap-8"
            >
              {[0, 1].map((slot) => (
                <div
                  key={slot}
                  className="border border-ksa-border bg-ksa-surface h-72 sm:h-80 animate-pulse"
                />
              ))}
            </div>
          ) : error ? (
            <div role="alert" className="border border-ksa-border bg-ksa-surface p-8 sm:p-10">
              <p className="ksa-eyebrow mb-3">Portfolio Unavailable</p>
              <p className="text-base text-ksa-ivory">{error}</p>
              <button
                type="button"
                onClick={() => {
                  setState({ status: 'loading', items: [], error: null })
                  setReloadToken((n) => n + 1)
                }}
                className="mt-6 ksa-btn-outline cursor-pointer"
              >
                Retry Loading
              </button>
            </div>
          ) : visibleProjects.length > 0 ? (
            <ProjectGrid projects={visibleProjects} promoteFirst={activeSector === 'all'} />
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
