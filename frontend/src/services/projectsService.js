/**
 * Architectural Portfolio Data Contract & Service Layer (Phase 10)
 * Read-only Supabase integration paired with schema/dev fallback safety.
 *
 * Production builds bundle zero dev fixtures; when Supabase schema is pending
 * (PGRST205 / 42P01) or unconfigured, public read queries return [] cleanly.
 */

import { isAuthenticatedCloudinaryUrl } from '../lib/cloudinaryMedia'
import { isSupabaseConfigured, supabase } from '../lib/supabaseClient'

export const PROJECT_STATUSES = [
  'Concept',
  'Design Development',
  'Under Construction',
  'Completed',
]

export const PUBLICATION_STATUSES = ['Draft', 'Published']

export const PROJECT_SECTORS = ['Residential', 'Commercial']

export const MEDIA_TYPES = [
  'Image',
  'Video',
  'Architectural Drawing',
  'Floor Plan',
  '3D Render',
]

export const TECHNICAL_MEDIA_TYPES = new Set(['Architectural Drawing', 'Floor Plan'])

const PUBLIC_PROJECT_SELECT = `
  id,
  slug,
  title,
  short_description,
  description,
  sector,
  services,
  location,
  year,
  project_status,
  cover_image,
  featured,
  publication_status,
  sort_order,
  created_at,
  updated_at,
  media:project_media(
    id,
    type,
    url,
    thumbnail_url,
    poster_url,
    alt,
    caption,
    width,
    height,
    sort_order,
    cloudinary_asset_id,
    cloudinary_public_id,
    cloudinary_resource_type,
    cloudinary_delivery_type,
    cloudinary_version,
    cloudinary_format,
    file_size_bytes,
    duration_seconds
  )
`

const SCHEMA_MISSING_CODES = new Set(['PGRST205', '42P01'])

function cleanString(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback
}

function isDevDemoRequested() {
  if (!import.meta.env.DEV || typeof window === 'undefined') return false
  const params = new URLSearchParams(window.location.search)
  return params.get('demoPortfolio') === '1' || window.__KSA_DEV_FIXTURES__ === true
}

function normalizeMediaRecord(item, index = 0, fallbackTitle = 'Architectural Study') {
  if (!item) return null
  const url = cleanString(item.url)
  if (!url) return null

  const type = MEDIA_TYPES.includes(item.type) ? item.type : 'Image'

  return {
    id: cleanString(String(item.id || ''), `media-${index + 1}`),
    type,
    url,
    thumbnailUrl: cleanString(item.thumbnailUrl || item.thumbnail_url, url),
    alt: cleanString(item.alt, fallbackTitle),
    caption: cleanString(item.caption),
    width: Number(item.width) > 0 ? Number(item.width) : 1600,
    height: Number(item.height) > 0 ? Number(item.height) : 1067,
    sortOrder: Number.isFinite(Number(item.sortOrder ?? item.sort_order))
      ? Number(item.sortOrder ?? item.sort_order)
      : index + 1,
    posterUrl: cleanString(item.posterUrl || item.poster_url),
    cloudinaryAssetId: cleanString(item.cloudinaryAssetId || item.cloudinary_asset_id),
    cloudinaryPublicId: cleanString(item.cloudinaryPublicId || item.cloudinary_public_id),
    cloudinaryResourceType:
      cleanString(item.cloudinaryResourceType || item.cloudinary_resource_type) || null,
    cloudinaryDeliveryType:
      cleanString(item.cloudinaryDeliveryType || item.cloudinary_delivery_type) || null,
    cloudinaryVersion:
      Number(item.cloudinaryVersion ?? item.cloudinary_version) > 0
        ? Number(item.cloudinaryVersion ?? item.cloudinary_version)
        : null,
    cloudinaryFormat: cleanString(item.cloudinaryFormat || item.cloudinary_format),
    fileSizeBytes:
      Number(item.fileSizeBytes ?? item.file_size_bytes) > 0
        ? Number(item.fileSizeBytes ?? item.file_size_bytes)
        : null,
    durationSeconds:
      Number(item.durationSeconds ?? item.duration_seconds) >= 0
        ? Number(item.durationSeconds ?? item.duration_seconds)
        : null,
  }
}

export function normalizeProjectRecord(record) {
  if (!record || !cleanString(record.title) || !cleanString(record.slug)) return null

  const rawCover = record.coverImage ?? record.cover_image
  const coverObj =
    rawCover && typeof rawCover === 'object'
      ? {
          url: cleanString(rawCover.url),
          thumbnailUrl: cleanString(
            rawCover.thumbnailUrl || rawCover.thumbnail_url,
            cleanString(rawCover.url)
          ),
          alt: cleanString(
            rawCover.alt,
            cleanString(record.coverAlt || record.cover_alt, record.title)
          ),
          width: Number(rawCover.width) > 0 ? Number(rawCover.width) : 1600,
          height: Number(rawCover.height) > 0 ? Number(rawCover.height) : 1067,
          cloudinaryPublicId: cleanString(
            rawCover.cloudinaryPublicId || rawCover.cloudinary_public_id
          ),
          cloudinaryResourceType:
            cleanString(rawCover.cloudinaryResourceType || rawCover.cloudinary_resource_type) ||
            null,
          cloudinaryDeliveryType:
            cleanString(rawCover.cloudinaryDeliveryType || rawCover.cloudinary_delivery_type) ||
            null,
        }
      : {
          url: cleanString(rawCover),
          thumbnailUrl: cleanString(rawCover),
          alt: cleanString(record.coverAlt || record.cover_alt, record.title),
          width:
            Number(record.coverWidth ?? record.cover_width) > 0
              ? Number(record.coverWidth ?? record.cover_width)
              : 1600,
          height:
            Number(record.coverHeight ?? record.cover_height) > 0
              ? Number(record.coverHeight ?? record.cover_height)
              : 1067,
          cloudinaryPublicId: cleanString(
            record.coverCloudinaryPublicId || record.cover_cloudinary_public_id
          ),
          cloudinaryResourceType:
            cleanString(
              record.coverCloudinaryResourceType || record.cover_cloudinary_resource_type
            ) || null,
        }

  const sector = cleanString(record.sector || record.category, 'Residential')
  const projectStatus = PROJECT_STATUSES.includes(record.projectStatus || record.project_status)
    ? record.projectStatus || record.project_status
    : ''
  const publicationStatus = PUBLICATION_STATUSES.includes(
    record.publicationStatus || record.publication_status
  )
    ? record.publicationStatus || record.publication_status
    : 'Published'

  const rawMedia = Array.isArray(record.media) ? record.media : []
  const isPublished = publicationStatus === 'Published'
  const safeCoverObj =
    isPublished &&
    (coverObj.cloudinaryDeliveryType === 'authenticated' ||
      isAuthenticatedCloudinaryUrl(coverObj.url))
      ? { ...coverObj, url: '', thumbnailUrl: '' }
      : coverObj

  const media = rawMedia
    .map((m, idx) => normalizeMediaRecord(m, idx, record.title))
    .filter((item) => {
      if (!item) return false
      if (
        isPublished &&
        (item.cloudinaryDeliveryType === 'authenticated' ||
          isAuthenticatedCloudinaryUrl(item.url))
      ) {
        return false
      }
      return true
    })
    .sort((a, b) => a.sortOrder - b.sortOrder)

  const services = Array.isArray(record.services)
    ? record.services.map((s) => cleanString(s)).filter(Boolean)
    : []

  const rawYear = record.year
  const year =
    rawYear === 0 || (typeof rawYear === 'number' && !Number.isNaN(rawYear)) || cleanString(rawYear)
      ? String(rawYear).trim()
      : ''

  return {
    id: String(record.id ?? record.slug),
    slug: cleanString(record.slug),
    title: cleanString(record.title),
    shortDescription: cleanString(
      record.shortDescription || record.short_description || record.summary
    ),
    description: cleanString(
      record.description || record.shortDescription || record.short_description || record.summary
    ),
    sector,
    category: sector,
    services,
    location: cleanString(record.location),
    year,
    projectStatus,
    coverImage: safeCoverObj,
    media,
    featured: Boolean(record.featured),
    publicationStatus,
    sortOrder: Number.isFinite(Number(record.sortOrder ?? record.sort_order))
      ? Number(record.sortOrder ?? record.sort_order)
      : 100,
    createdAt: cleanString(record.createdAt || record.created_at),
    updatedAt: cleanString(record.updatedAt || record.updated_at),
  }
}

export function getPublishedProjects(sourceRecords = []) {
  if (!Array.isArray(sourceRecords) || sourceRecords.length === 0) {
    return []
  }

  return sourceRecords
    .map(normalizeProjectRecord)
    .filter((p) => p && p.publicationStatus === 'Published')
    .sort((a, b) => a.sortOrder - b.sortOrder)
}

function handleSupabaseQueryFailure(error) {
  if (!error) return null
  if (SCHEMA_MISSING_CODES.has(error.code)) {
    if (import.meta.env.DEV) {
      console.warn(
        '[KSA] Supabase schema is not yet applied (`public.projects` unavailable); displaying empty state.'
      )
    }
    return []
  }
  throw new Error(error.message || 'Unable to query architectural projects from Supabase.')
}

async function resolveCustomOrDevRecords(customSourceRecords = null) {
  if (Array.isArray(customSourceRecords)) {
    return customSourceRecords
  }

  // Strictly isolated dev-only fixtures: direct import.meta.env.DEV guard lets Vite/Rolldown drop the chunk completely
  if (import.meta.env.DEV && isDevDemoRequested()) {
    const mod = await import('../dev/projectFixtures.js')
    return mod.DEV_PROJECT_FIXTURES
  }

  return null
}

export async function fetchPublishedProjects({ sector = 'all', sourceRecords = null } = {}) {
  const localRecords = await resolveCustomOrDevRecords(sourceRecords)
  const cleanSector = cleanString(sector).toLowerCase()

  if (localRecords !== null) {
    const published = getPublishedProjects(localRecords)
    if (!cleanSector || cleanSector === 'all') return published
    return published.filter((project) => project.sector.toLowerCase() === cleanSector)
  }

  if (!isSupabaseConfigured()) {
    return []
  }

  let query = supabase
    .from('projects')
    .select(PUBLIC_PROJECT_SELECT)
    .eq('publication_status', 'Published')
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: false })

  if (cleanSector && cleanSector !== 'all') {
    const sectorMatch = PROJECT_SECTORS.find((s) => s.toLowerCase() === cleanSector)
    if (sectorMatch) {
      query = query.eq('sector', sectorMatch)
    }
  }

  const { data, error } = await query
  if (error) {
    return handleSupabaseQueryFailure(error)
  }

  return getPublishedProjects(data || [])
}

export async function fetchFeaturedPublishedProjects({ limit = 4, sourceRecords = null } = {}) {
  const localRecords = await resolveCustomOrDevRecords(sourceRecords)

  if (localRecords !== null) {
    const published = getPublishedProjects(localRecords)
    const featured = published.filter((project) => project.featured)
    return (featured.length > 0 ? featured : published).slice(0, limit)
  }

  if (!isSupabaseConfigured()) {
    return []
  }

  const { data, error } = await supabase
    .from('projects')
    .select(PUBLIC_PROJECT_SELECT)
    .eq('publication_status', 'Published')
    .order('featured', { ascending: false })
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: false })
    .limit(limit)

  if (error) {
    return handleSupabaseQueryFailure(error)
  }

  return getPublishedProjects(data || [])
}

export async function fetchPublishedProjectBySlug(slug, { sourceRecords = null } = {}) {
  const targetSlug = cleanString(slug)
  if (!targetSlug) return null

  const localRecords = await resolveCustomOrDevRecords(sourceRecords)
  if (localRecords !== null) {
    return getPublishedProjects(localRecords).find((p) => p.slug === targetSlug) || null
  }

  if (!isSupabaseConfigured()) {
    return null
  }

  const { data, error } = await supabase
    .from('projects')
    .select(PUBLIC_PROJECT_SELECT)
    .eq('slug', targetSlug)
    .eq('publication_status', 'Published')
    .maybeSingle()

  if (error) {
    const fallback = handleSupabaseQueryFailure(error)
    return Array.isArray(fallback) ? null : fallback
  }

  if (!data) return null
  const normalized = normalizeProjectRecord(data)
  return normalized && normalized.publicationStatus === 'Published' ? normalized : null
}

export async function fetchPublishedProjectsBySector(sector, options = {}) {
  return fetchPublishedProjects({ ...options, sector })
}

export async function fetchRelatedPublishedProjects(
  currentSlug,
  { limit = 2, sourceRecords = null } = {}
) {
  const published = await fetchPublishedProjects({ sourceRecords })
  const current = published.find((p) => p.slug === currentSlug)
  const candidates = published.filter((p) => p.slug !== currentSlug)

  if (candidates.length === 0) return []

  candidates.sort((a, b) => {
    const aSame = current && a.sector === current.sector ? 0 : 1
    const bSame = current && b.sector === current.sector ? 0 : 1
    if (aSame !== bSame) return aSame - bSame
    return a.sortOrder - b.sortOrder
  })

  return candidates.slice(0, limit)
}
