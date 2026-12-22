import { siteConfig } from '../../config/siteConfig'

function resolveServiceTitle(slugOrTitle) {
  const match = siteConfig.services.find(
    (s) => s.slug === slugOrTitle || s.title.toLowerCase() === String(slugOrTitle).toLowerCase()
  )
  return match ? match.title : slugOrTitle
}

export default function ProjectMetadata({ project }) {
  if (!project) return null

  const metaRows = [
    project.type ? { label: 'Project Type', value: project.type } : null,
    project.category ? { label: 'Category', value: project.category } : null,
    project.projectStatus ? { label: 'Project Status', value: project.projectStatus } : null,
    project.location ? { label: 'Location', value: project.location } : null,
    project.year ? { label: 'Year', value: project.year } : null,
  ].filter(Boolean)

  const serviceLabels = (project.services || []).map(resolveServiceTitle)

  return (
    <section
      aria-labelledby="project-overview-heading"
      className="py-16 sm:py-24 border-b border-ksa-border bg-ksa-black"
    >
      <div className="ksa-container">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-16 items-start">
          {/* Official Project Narrative */}
          <div className="lg:col-span-7">
            <p className="ksa-eyebrow mb-4">Project Overview</p>
            <h2 id="project-overview-heading" className="sr-only">
              Project Overview and Design Context
            </h2>
            {project.description && (
              <p className="text-base sm:text-xl text-ksa-ivory/90 leading-[1.65] whitespace-pre-line">
                {project.description}
              </p>
            )}
          </div>

          {/* Architectural Specifications */}
          {(metaRows.length > 0 || serviceLabels.length > 0) && (
            <div className="lg:col-span-5 border border-ksa-border bg-ksa-surface p-6 sm:p-8">
              <p className="font-display text-[11px] uppercase tracking-[0.22em] text-ksa-orange pb-4 border-b border-ksa-border">
                Project Dossier
              </p>

              <dl className="divide-y divide-ksa-border">
                {metaRows.map((row) => (
                  <div key={row.label} className="py-4 flex items-baseline justify-between gap-4">
                    <dt className="font-display text-[11px] uppercase tracking-[0.18em] text-ksa-muted">
                      {row.label}
                    </dt>
                    <dd className="text-sm font-medium text-ksa-ivory text-right">{row.value}</dd>
                  </div>
                ))}

                {serviceLabels.length > 0 && (
                  <div className="pt-4">
                    <dt className="font-display text-[11px] uppercase tracking-[0.18em] text-ksa-muted mb-3">
                      Architectural Services
                    </dt>
                    <dd>
                      <ul className="space-y-1.5 text-sm text-ksa-ivory">
                        {serviceLabels.map((title) => (
                          <li key={title} className="flex items-center gap-2">
                            <span className="w-1.5 h-1.5 bg-ksa-orange inline-block shrink-0" />
                            <span>{title}</span>
                          </li>
                        ))}
                      </ul>
                    </dd>
                  </div>
                )}
              </dl>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
