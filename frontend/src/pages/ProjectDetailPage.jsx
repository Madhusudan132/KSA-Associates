import { useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import MediaLightbox from '../components/projects/MediaLightbox'
import ProjectGallery from '../components/projects/ProjectGallery'
import ProjectHero from '../components/projects/ProjectHero'
import ProjectInquiry from '../components/projects/ProjectInquiry'
import ProjectMetadata from '../components/projects/ProjectMetadata'
import ProjectNotFound from '../components/projects/ProjectNotFound'
import RelatedProjects from '../components/projects/RelatedProjects'
import { siteConfig } from '../config/siteConfig'
import { useDocumentMetadata } from '../lib/seo'
import {
  fetchPublishedProjectBySlug,
  fetchRelatedPublishedProjects,
} from '../services/projectsService'

export default function ProjectDetailPage() {
  const { slug } = useParams()
  const [reloadToken, setReloadToken] = useState(0)
  const [state, setState] = useState({
    resolvedSlug: null,
    project: null,
    related: [],
    error: null,
  })
  const [lightboxState, setLightboxState] = useState({ slug: null, index: -1 })

  useEffect(() => {
    let active = true

    Promise.all([
      fetchPublishedProjectBySlug(slug),
      fetchRelatedPublishedProjects(slug, { limit: 2 }),
    ])
      .then(([record, relatedItems]) => {
        if (active) {
          setState({
            resolvedSlug: slug,
            project: record,
            related: record ? relatedItems : [],
            error: null,
          })
        }
      })
      .catch((err) => {
        if (active) {
          setState({
            resolvedSlug: slug,
            project: null,
            related: [],
            error: err instanceof Error ? err.message : 'Unable to load project details.',
          })
        }
      })

    return () => {
      active = false
    }
  }, [reloadToken, slug])

  const loading = state.resolvedSlug !== slug
  const project = loading ? null : state.project
  const related = loading ? [] : state.related
  const error = loading ? null : state.error
  const activeLightboxIndex = lightboxState.slug === slug ? lightboxState.index : -1

  const coverUrl =
    typeof project?.coverImage === 'string' ? project.coverImage : project?.coverImage?.url || ''

  useDocumentMetadata({
    title: project
      ? `${project.title} | ${siteConfig.brand.name}`
      : `Project Unavailable | ${siteConfig.brand.name}`,
    description: project?.shortDescription || project?.description || siteConfig.selectedWork.subtitle,
    path: slug ? `/projects/${slug}` : '/projects',
    image: coverUrl && !coverUrl.startsWith('data:') ? coverUrl : '',
    robots: !loading && !project ? 'noindex, nofollow' : '',
  })

  const lightboxItems = useMemo(() => {
    if (!project) return []
    if (Array.isArray(project.media) && project.media.length > 0) {
      return project.media.filter((item) => item.type !== 'Video')
    }
    if (project.coverImage?.url) {
      return [
        {
          id: `${project.id}-cover`,
          type: project.type || '3D Render',
          url: project.coverImage.url,
          alt: project.coverImage.alt || project.title,
          caption: project.title,
          width: project.coverImage.width || 1600,
          height: project.coverImage.height || 1000,
        },
      ]
    }
    return []
  }, [project])

  if (loading) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="pt-[124px] lg:pt-[144px] pb-24 bg-ksa-black min-h-[76vh]"
      >
        <div className="ksa-container space-y-8">
          <div className="h-12 w-2/3 bg-ksa-surface border border-ksa-border animate-pulse" />
          <div className="h-[52vh] bg-ksa-surface border border-ksa-border animate-pulse" />
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <section className="pt-[128px] lg:pt-[148px] pb-24 bg-ksa-black min-h-[72vh]">
        <div className="ksa-container">
          <div role="alert" className="border border-ksa-border bg-ksa-surface p-8 sm:p-10">
            <p className="ksa-eyebrow mb-3">Commission Unavailable</p>
            <p className="text-base text-ksa-ivory">{error}</p>
            <button
              type="button"
              onClick={() => {
                setState({ resolvedSlug: null, project: null, related: [], error: null })
                setReloadToken((n) => n + 1)
              }}
              className="mt-6 ksa-btn-outline cursor-pointer"
            >
              Retry Loading
            </button>
          </div>
        </div>
      </section>
    )
  }

  if (!project) {
    return <ProjectNotFound slug={slug} />
  }

  return (
    <article>
      <ProjectHero
        project={project}
        onOpenLightbox={lightboxItems.length > 0 ? (idx) => setLightboxState({ slug, index: idx }) : null}
      />
      <ProjectMetadata project={project} />
      <ProjectGallery
        media={project.media}
        lightboxItems={lightboxItems}
        onOpenLightbox={(idx) => setLightboxState({ slug, index: idx })}
      />
      <RelatedProjects projects={related} />
      <ProjectInquiry project={project} />

      <MediaLightbox
        items={lightboxItems}
        activeIndex={activeLightboxIndex}
        onClose={() => setLightboxState({ slug, index: -1 })}
        onNavigate={(idx) => setLightboxState({ slug, index: idx })}
      />
    </article>
  )
}
