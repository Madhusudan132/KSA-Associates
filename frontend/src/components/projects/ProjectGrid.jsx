import ProjectCard from './ProjectCard'

export default function ProjectGrid({ projects = [], promoteFirst = true }) {
  if (!Array.isArray(projects) || projects.length === 0) {
    return null
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 sm:gap-8">
      {projects.map((project, index) => (
        <ProjectCard
          key={project.id}
          project={project}
          featured={
            promoteFirst && (project.featured ? index === 0 : projects.length > 2 && index === 0)
          }
        />
      ))}
    </div>
  )
}
