import { COMING_SOON_PLACEHOLDERS, STATIC_PROJECTS } from '../data/projects'

export const PROJECT_STATUSES = ['Concept', 'Under Construction', 'Completed']
export const PROJECT_SECTORS = ['Residential', 'Interior Design']
export const MEDIA_TYPES = [
  'Image',
  'Floor Plan',
  'Architectural Drawing',
  '3D Render',
  'Video',
]

export const TECHNICAL_MEDIA_TYPES = new Set(['Floor Plan', 'Architectural Drawing'])

export { COMING_SOON_PLACEHOLDERS }

function cleanString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeMediaItem(item, index = 0, defaultType = 'Image', projectTitle = '') {
  if (!item) return null

  if (typeof item === 'string') {
    const url = cleanString(item)
    if (!url) return null
    return {
      id: `media-${defaultType.toLowerCase().replace(/\s+/g, '-')}-${index}`,
      type: defaultType,
      url,
      posterUrl: '',
      alt: projectTitle || `${defaultType} ${index + 1}`,
      caption: '',
      width: 1600,
      height: 1000,
      order: index + 1,
    }
  }

  if (typeof item !== 'object') return null
  const url = cleanString(item.url || item.src)
  if (!url) return null

  const type = MEDIA_TYPES.includes(item.type) ? item.type : defaultType
  const parsedWidth = Number(item.width)
  const parsedHeight = Number(item.height)

  return {
    id: cleanString(item.id) || `media-${type.toLowerCase().replace(/\s+/g, '-')}-${index}`,
    type,
    url,
    posterUrl: cleanString(item.posterUrl || item.poster),
    alt: cleanString(item.alt) || projectTitle || `${type} ${index + 1}`,
    caption: cleanString(item.caption),
    width: Number.isFinite(parsedWidth) && parsedWidth > 0 ? parsedWidth : 1600,
    height: Number.isFinite(parsedHeight) && parsedHeight > 0 ? parsedHeight : 1000,
    order: Number.isFinite(Number(item.order)) ? Number(item.order) : index + 1,
  }
}

function collectProjectMedia(record, title) {
  if (Array.isArray(record.media) && record.media.length > 0) {
    return record.media
      .map((item, idx) => normalizeMediaItem(item, idx, 'Image', title))
      .filter(Boolean)
      .sort((a, b) => a.order - b.order)
  }

  const combined = []
  const buckets = [
    [record.galleryImages, 'Image'],
    [record.renders, '3D Render'],
    [record.floorPlans, 'Floor Plan'],
    [record.drawings, 'Architectural Drawing'],
    [record.videos, 'Video'],
  ]

  for (const [list, defaultType] of buckets) {
    if (!Array.isArray(list)) continue
    list.forEach((entry) => {
      const normalized = normalizeMediaItem(entry, combined.length, defaultType, title)
      if (normalized) combined.push(normalized)
    })
  }

  return combined
}

/**
 * Normalizes a static project record into the shape expected by public portfolio views.
 */
export function normalizeProjectRecord(record) {
  if (!record || typeof record !== 'object') return null

  const title = cleanString(record.title)
  const slug = cleanString(record.slug)
  if (!title || !slug) return null

  const sectorRaw = cleanString(record.category || record.sector)
  const sector =
    PROJECT_SECTORS.find((entry) => entry.toLowerCase() === sectorRaw.toLowerCase()) ||
    sectorRaw ||
    'Residential'

  const category = cleanString(record.category) || sector
  const type = cleanString(record.type)
  const statusRaw = cleanString(record.projectStatus || record.status)
  const projectStatus = PROJECT_STATUSES.includes(statusRaw) ? statusRaw : statusRaw

  let coverImage = null
  if (typeof record.coverImage === 'string' && cleanString(record.coverImage)) {
    coverImage = {
      url: cleanString(record.coverImage),
      alt: title,
      width: 1600,
      height: 1000,
      objectPosition: 'center center',
    }
  } else if (record.coverImage && typeof record.coverImage === 'object') {
    const coverUrl = cleanString(record.coverImage.url || record.coverImage.src)
    if (coverUrl) {
      coverImage = {
        url: coverUrl,
        alt: cleanString(record.coverImage.alt) || title,
        width: Number(record.coverImage.width) > 0 ? Number(record.coverImage.width) : 1600,
        height: Number(record.coverImage.height) > 0 ? Number(record.coverImage.height) : 1000,
        objectPosition: cleanString(record.coverImage.objectPosition) || 'center center',
      }
    }
  }

  const services = Array.isArray(record.services)
    ? record.services.map(cleanString).filter(Boolean)
    : []

  const media = collectProjectMedia(record, title)

  return {
    id: cleanString(record.id) || slug,
    slug,
    title,
    sector,
    category,
    type,
    location: cleanString(record.location),
    year: record.year != null ? String(record.year).trim() : '',
    projectStatus,
    shortDescription: cleanString(record.shortDescription),
    description: cleanString(record.description),
    services,
    featured: Boolean(record.featured),
    sortOrder: Number.isFinite(Number(record.sortOrder)) ? Number(record.sortOrder) : 999,
    coverImage,
    media,
  }
}

function getNormalizedProjects() {
  return STATIC_PROJECTS.map(normalizeProjectRecord)
    .filter(Boolean)
    .sort((a, b) => a.sortOrder - b.sortOrder)
}

export function getPublishedProjects() {
  return getNormalizedProjects()
}

export async function fetchPublishedProjects() {
  return getNormalizedProjects()
}

export async function fetchFeaturedPublishedProjects({ limit = 4 } = {}) {
  const all = getNormalizedProjects()
  const featured = all.filter((project) => project.featured)
  const source = featured.length > 0 ? featured : all
  return source.slice(0, Math.max(0, limit))
}

export async function fetchPublishedProjectBySlug(slug) {
  const target = cleanString(slug).toLowerCase()
  if (!target) return null
  return getNormalizedProjects().find((project) => project.slug.toLowerCase() === target) || null
}

export async function fetchPublishedProjectsBySector(sector) {
  const target = cleanString(sector).toLowerCase()
  const all = getNormalizedProjects()
  if (!target || target === 'all') return all
  return all.filter(
    (project) =>
      project.category.toLowerCase() === target || project.sector.toLowerCase() === target
  )
}

export async function fetchRelatedPublishedProjects(currentSlug, { limit = 2 } = {}) {
  const target = cleanString(currentSlug).toLowerCase()
  const all = getNormalizedProjects()
  const current = all.find((project) => project.slug.toLowerCase() === target)
  const candidates = all.filter((project) => project.slug.toLowerCase() !== target)

  if (!current) {
    return candidates.slice(0, Math.max(0, limit))
  }

  const sameCategory = candidates.filter(
    (project) => project.category.toLowerCase() === current.category.toLowerCase()
  )
  const otherCategory = candidates.filter(
    (project) => project.category.toLowerCase() !== current.category.toLowerCase()
  )

  return [...sameCategory, ...otherCategory].slice(0, Math.max(0, limit))
}
