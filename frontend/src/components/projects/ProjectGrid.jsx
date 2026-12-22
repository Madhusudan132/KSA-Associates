import ProjectCard from './ProjectCard'
import ProjectPlaceholderCard from './ProjectPlaceholderCard'

export default function ProjectGrid({
  projects = [],
  placeholders = [],
  promoteFirst = true,
}) {
  const safeProjects = Array.isArray(projects) ? projects : []
  const safePlaceholders = Array.isArray(placeholders) ? placeholders : []

  if (safeProjects.length === 0 && safePlaceholders.length === 0) {
    return null
  }

  return (
    <div data-reveal-stagger="" className="grid grid-cols-1 lg:grid-cols-2 gap-6 sm:gap-8">
      {safeProjects.map((project, index) => (
        <ProjectCard
          key={project.id}
          project={project}
          featured={
            promoteFirst &&
            (project.featured ? index === 0 : safeProjects.length > 2 && index === 0)
          }
        />
      ))}

      {safePlaceholders.map((placeholder) => (
        <ProjectPlaceholderCard key={placeholder.id} placeholder={placeholder} />
      ))}
    </div>
  )
}
