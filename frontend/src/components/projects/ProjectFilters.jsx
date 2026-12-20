import { PROJECT_SECTORS } from '../../services/projectsService'

const FILTER_OPTIONS = [
  { id: 'all', label: 'All Projects' },
  ...PROJECT_SECTORS.map((sector) => ({ id: sector.toLowerCase(), label: sector })),
]

export default function ProjectFilters({
  activeSector = 'all',
  totalCount = 0,
  onChangeSector,
}) {
  // Hide unnecessary filters when there are insufficient published projects
  if (totalCount < 2) {
    return null
  }

  return (
    <div
      role="group"
      aria-label="Filter projects by sector"
      className="flex flex-wrap items-center gap-2 sm:gap-3"
    >
      {FILTER_OPTIONS.map((option) => {
        const isActive = activeSector === option.id
        return (
          <button
            key={option.id}
            type="button"
            aria-pressed={isActive}
            onClick={() => onChangeSector(option.id)}
            className={`px-4 py-2 font-display text-xs uppercase tracking-[0.18em] border transition-colors cursor-pointer ${
              isActive
                ? 'bg-ksa-orange text-black border-ksa-orange font-semibold'
                : 'bg-transparent text-ksa-muted border-ksa-border hover:border-ksa-ivory hover:text-ksa-ivory'
            }`}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}
