/**
 * Administrative Studio Project Service (Phase 12)
 *
 * Security & Integrity Rules:
 * - Uses the authenticated Supabase client strictly under PostgreSQL RLS (`public.is_admin()`).
 * - Never bundles service-role keys, never falls back to dev fixtures, never mutates Cloudinary.
 * - Enforces Draft-only creation and preserves existing `publication_status` / `cover_image` on edits.
 * - Fails closed when verifying eligibility for Draft deletion (note: frontend checks are paired
 *   with a Draft filter on DELETE, while existing RLS remains authoritative).
 */

import { siteConfig } from '../config/siteConfig'
import { isSupabaseConfigured, supabase } from '../lib/supabaseClient'
import {
  PROJECT_SECTORS,
  PROJECT_STATUSES,
  PUBLICATION_STATUSES,
} from './projectsService'

export { PROJECT_SECTORS, PROJECT_STATUSES, PUBLICATION_STATUSES }

export const ADMIN_SERVICE_OPTIONS = siteConfig.services.map((service) => ({
  slug: service.slug,
  title: service.title,
}))

export const ADMIN_PROJECT_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const ADMIN_PROJECT_YEAR_REGEX = /^[0-9]{4}$/
export const ADMIN_PROJECT_UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const ADMIN_PROJECTS_PAGE_SIZE = 12
export const ATOMIC_PROJECT_DELETION_ENABLED = true
export const ATOMIC_DELETION_DISABLED_REASON =
  'Project deletion is temporarily disabled until atomic database-side enforcement (002_atomic_draft_project_delete.sql) is approved and applied.'

export function isAbortError(error) {
  if (!error) return false
  const name = typeof error.name === 'string' ? error.name : ''
  const code = typeof error.code === 'string' ? error.code : ''
  const msg = typeof error.message === 'string' ? error.message.toLowerCase() : ''
  return name === 'AbortError' || code === 'ABORT_ERR' || code === '20' || msg.includes('aborted')
}

const ADMIN_PROJECT_LIST_SELECT = `
  id,
  slug,
  title,
  short_description,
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
  media:project_media(count),
  inquiries:inquiries(count)
`

const ADMIN_PROJECT_DETAIL_SELECT = `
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
  publication_generation,
  active_publication_op_id,
  active_publication_state,
  active_publication_expires_at,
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
    draft_cloudinary_public_id,
    cloudinary_resource_type,
    cloudinary_delivery_type,
    cloudinary_version,
    cloudinary_format,
    publication_generation,
    retired_public_ids,
    file_size_bytes,
    duration_seconds
  ),
  inquiries:inquiries(count)
`

const ADMIN_DASHBOARD_RECENT_SELECT = `
  id,
  slug,
  title,
  sector,
  location,
  year,
  project_status,
  publication_status,
  featured,
  sort_order,
  created_at,
  updated_at
`

function cleanString(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback
}

export function formatAdminDate(isoString) {
  if (!isoString) return '—'
  const date = new Date(isoString)
  if (Number.isNaN(date.getTime())) return '—'

  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date)
}

function extractEmbeddedCount(value) {
  if (Array.isArray(value) && value.length > 0) {
    const raw = Number(value[0]?.count)
    return Number.isFinite(raw) && raw >= 0 ? raw : null
  }
  return null
}

export function isEmptyCoverObject(rawCover) {
  return (
    rawCover !== null &&
    typeof rawCover === 'object' &&
    !Array.isArray(rawCover) &&
    Object.keys(rawCover).length === 0
  )
}

export function hasCoverAsset(rawCover) {
  if (!rawCover) return false
  if (typeof rawCover === 'string') {
    return Boolean(rawCover.trim())
  }
  if (typeof rawCover === 'object') {
    return Boolean(
      cleanString(rawCover.url) ||
        cleanString(rawCover.thumbnail_url) ||
        cleanString(rawCover.thumbnailUrl) ||
        cleanString(rawCover.cloudinary_public_id) ||
        cleanString(rawCover.cloudinaryPublicId)
    )
  }
  return false
}

export function slugifyProjectTitle(value) {
  return cleanString(value)
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120)
}

function sanitizePostgrestSearch(value) {
  return cleanString(value)
    .replace(/[(),*%_\\"':;{}[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
}

export function normalizeAdminProject(record) {
  if (!record || !record.id) return null

  const rawCover =
    record.cover_image && typeof record.cover_image === 'object' ? record.cover_image : {}

  const coverUrl = cleanString(rawCover.url)
  const coverThumbnail = cleanString(rawCover.thumbnail_url || rawCover.thumbnailUrl, coverUrl)
  const coverPublicId = cleanString(
    rawCover.cloudinary_public_id || rawCover.cloudinaryPublicId
  )
  const coverPresent = hasCoverAsset(record.cover_image)

  const mediaList =
    Array.isArray(record.media) && record.media.length > 0 && !('count' in record.media[0])
      ? record.media
          .map((item, idx) => ({
            id: String(item.id || idx),
            type: cleanString(item.type, 'Image'),
            url: cleanString(item.url),
            thumbnailUrl: cleanString(item.thumbnail_url, cleanString(item.url)),
            posterUrl: cleanString(item.poster_url),
            alt: cleanString(item.alt),
            caption: cleanString(item.caption),
            width: Number(item.width) > 0 ? Number(item.width) : 1600,
            height: Number(item.height) > 0 ? Number(item.height) : 1067,
            sortOrder: Number.isFinite(Number(item.sort_order)) ? Number(item.sort_order) : idx,
            cloudinaryAssetId: cleanString(item.cloudinary_asset_id),
            cloudinaryPublicId: cleanString(item.cloudinary_public_id),
            draftCloudinaryPublicId: cleanString(item.draft_cloudinary_public_id),
            cloudinaryResourceType: cleanString(item.cloudinary_resource_type) || null,
            cloudinaryDeliveryType: cleanString(item.cloudinary_delivery_type) || 'authenticated',
            cloudinaryVersion:
              Number(item.cloudinary_version) > 0 ? Number(item.cloudinary_version) : null,
            cloudinaryFormat: cleanString(item.cloudinary_format),
            publicationGeneration: Number(item.publication_generation) || 0,
            retiredPublicIds: Array.isArray(item.retired_public_ids)
              ? item.retired_public_ids.filter((r) => typeof r === 'string' && r.trim())
              : [],
            fileSizeBytes:
              Number(item.file_size_bytes) > 0 ? Number(item.file_size_bytes) : null,
            durationSeconds:
              Number(item.duration_seconds) >= 0 ? Number(item.duration_seconds) : null,
          }))
          .sort((a, b) => a.sortOrder - b.sortOrder)
      : []

  const mediaCount = !Array.isArray(record.media)
    ? null
    : record.media.length > 0 && 'count' in record.media[0]
      ? extractEmbeddedCount(record.media)
      : mediaList.length

  const inquiryCount = !Array.isArray(record.inquiries)
    ? null
    : extractEmbeddedCount(record.inquiries)

  const publicationStatus = PUBLICATION_STATUSES.includes(record.publication_status)
    ? record.publication_status
    : 'Draft'

  const sector = PROJECT_SECTORS.includes(record.sector) ? record.sector : 'Residential'
  const projectStatus = PROJECT_STATUSES.includes(record.project_status)
    ? record.project_status
    : 'Concept'

  const isDraft = publicationStatus === 'Draft'
  const activePubOpId = cleanString(record.active_publication_op_id) || null
  const activePubState = cleanString(record.active_publication_state, 'idle') || 'idle'
  const activePubExpiresAt = cleanString(record.active_publication_expires_at) || null
  const activePubLockHeld =
    Boolean(activePubOpId) &&
    Boolean(activePubExpiresAt) &&
    new Date(activePubExpiresAt).getTime() > Date.now()
  const countsKnown = mediaCount !== null && inquiryCount !== null
  const coverStrictlyEmpty = isEmptyCoverObject(record.cover_image)

  const deletionEligibility = !ATOMIC_PROJECT_DELETION_ENABLED
    ? {
        eligible: false,
        reason: ATOMIC_DELETION_DISABLED_REASON,
      }
    : {
        eligible:
          isDraft &&
          !activePubLockHeld &&
          countsKnown &&
          mediaCount === 0 &&
          inquiryCount === 0 &&
          coverStrictlyEmpty,
        reason: !isDraft
          ? 'Published projects cannot be deleted.'
          : activePubLockHeld
            ? 'A visibility transition lock is currently active for this project.'
            : !countsKnown
              ? 'Deletion eligibility could not be verified.'
              : !coverStrictlyEmpty
                ? 'Only drafts with an empty cover_image ({}) may be deleted.'
                : mediaCount > 0
                  ? 'Projects with attached media records cannot be deleted.'
                  : inquiryCount > 0
                    ? 'Projects linked to client inquiries cannot be deleted.'
                    : '',
      }

  return {
    id: String(record.id),
    slug: cleanString(record.slug),
    title: cleanString(record.title),
    shortDescription: cleanString(record.short_description),
    description: cleanString(record.description),
    sector,
    services: Array.isArray(record.services)
      ? record.services.map((item) => cleanString(item)).filter(Boolean)
      : [],
    location: cleanString(record.location),
    year: cleanString(record.year),
    projectStatus,
    coverImage: {
      url: coverUrl,
      thumbnailUrl: coverThumbnail,
      alt: cleanString(rawCover.alt),
      cloudinaryPublicId: coverPublicId,
      cloudinaryDeliveryType:
        cleanString(rawCover.cloudinary_delivery_type || rawCover.cloudinaryDeliveryType) || null,
      sourceMediaId: cleanString(rawCover.source_media_id || rawCover.sourceMediaId) || null,
      hasAsset: coverPresent,
    },
    media: mediaList,
    mediaCount,
    inquiryCount,
    featured: Boolean(record.featured),
    publicationStatus,
    publicationGeneration: Number(record.publication_generation) || 0,
    activePublicationOpId: activePubOpId,
    activePublicationState: activePubState,
    activePublicationExpiresAt: activePubExpiresAt,
    activePublicationLockHeld: activePubLockHeld,
    isDeletionActive: activePubState === 'deleting' && activePubLockHeld,
    sortOrder: Number.isFinite(Number(record.sort_order)) ? Number(record.sort_order) : 100,
    createdAt: cleanString(record.created_at),
    updatedAt: cleanString(record.updated_at),
    deletionEligibility: {
      ...deletionEligibility,
      canDeleteWithMedia: Boolean(
        ATOMIC_PROJECT_DELETION_ENABLED &&
          isDraft &&
          !activePubLockHeld &&
          countsKnown &&
          inquiryCount === 0
      ),
    },
  }
}

export function mapAdminProjectError(error, fallbackMessage = 'Operation could not be completed.') {
  if (!isSupabaseConfigured()) {
    return 'Studio database connection is not configured.'
  }

  if (!error) return fallbackMessage

  const code = cleanString(String(error.code || '')).toUpperCase()
  const status = Number(error.status || 0)
  const rawMessage = cleanString(error.message)
  const lower = rawMessage.toLowerCase()

  if (code === '23505' || lower.includes('duplicate key') || lower.includes('projects_slug_key')) {
    return 'This URL slug is already assigned to another project. Choose a unique slug.'
  }

  if (code === '23514' || lower.includes('check constraint')) {
    if (lower.includes('slug')) {
      return 'URL slug may only use lowercase letters, numbers, and single hyphens.'
    }
    if (lower.includes('title')) {
      return 'Project title must be between 2 and 180 characters.'
    }
    if (lower.includes('short_description')) {
      return 'Short description cannot exceed 400 characters.'
    }
    if (lower.includes('year')) {
      return 'Project year must be a valid 4-digit year or left blank.'
    }
    if (lower.includes('location')) {
      return 'Location cannot exceed 160 characters.'
    }
    return 'One or more project fields violate database formatting rules.'
  }

  if (
    code === 'PGRST301' ||
    code === 'PGRST302' ||
    code === 'PGRST303' ||
    lower.includes('jwt expired') ||
    lower.includes('invalid jwt') ||
    lower.includes('session expired')
  ) {
    return 'Your administrator session has expired. Sign in again to continue.'
  }

  if (
    code === '42501' ||
    status === 401 ||
    status === 403 ||
    lower.includes('row-level security') ||
    lower.includes('permission denied') ||
    lower.includes('insufficient_privilege')
  ) {
    if (lower.includes('published')) {
      return 'Published projects are protected and cannot be deleted.'
    }
    return 'Administrator permission was denied. Verify your active administrator session and try again.'
  }

  if (code === '23503') {
    if (lower.includes('cover_image')) {
      return 'Only projects with an empty cover_image ({}) may be deleted.'
    }
    if (lower.includes('media')) {
      return 'Projects with attached media records cannot be deleted.'
    }
    if (lower.includes('inquir')) {
      return 'Projects linked to client inquiries cannot be deleted.'
    }
    return 'Related records prevent this operation from completing.'
  }

  if (code === '22023') {
    return 'A valid project identifier or parameter is required.'
  }

  if (code === '40001' || lower.includes('deletion authority') || lower.includes('currently active')) {
    return 'Another visibility transition or project deletion is currently active. Please wait and retry.'
  }

  if (code === '0A000') {
    return 'Project deletion requires READ COMMITTED transaction isolation.'
  }

  if (code === 'PGRST202') {
    return 'The atomic deletion database function is not installed. Apply migration 002 before enabling deletion.'
  }

  if (code === 'PGRST116' || code === 'P0002') {
    return 'The requested project record could not be found or was already deleted.'
  }

  if (code === 'PGRST205' || code === '42P01') {
    return 'The studio database schema is not available.'
  }

  if (
    lower.includes('failed to fetch') ||
    lower.includes('network') ||
    lower.includes('fetch')
  ) {
    return 'Unable to reach the studio database. Check your connection and retry.'
  }

  return fallbackMessage
}

export function validateAdminProjectInput(input) {
  const title = cleanString(input?.title)
  const slug = cleanString(input?.slug).toLowerCase()
  const shortDescription = cleanString(input?.shortDescription)
  const description = cleanString(input?.description)
  const sector = cleanString(input?.sector)
  const projectStatus = cleanString(input?.projectStatus)
  const location = cleanString(input?.location)
  const year = cleanString(input?.year)
  const rawSortOrder = String(input?.sortOrder ?? '100').trim()
  const featured = Boolean(input?.featured)

  const allowedServiceSlugs = new Set(ADMIN_SERVICE_OPTIONS.map((item) => item.slug))
  const services = Array.isArray(input?.services)
    ? Array.from(
        new Set(
          input.services
            .map((item) => cleanString(item))
            .filter((item) => allowedServiceSlugs.has(item))
        )
      )
    : []

  const errors = {}

  if (title.length < 2 || title.length > 180) {
    errors.title = 'Project title must be between 2 and 180 characters.'
  }

  if (!slug) {
    errors.slug = 'Enter a URL slug for this project.'
  } else if (!ADMIN_PROJECT_SLUG_REGEX.test(slug)) {
    errors.slug = 'Use lowercase letters, numbers, and single hyphens only (e.g. serene-courtyard-villa).'
  }

  if (shortDescription.length > 400) {
    errors.shortDescription = 'Short description cannot exceed 400 characters.'
  }

  if (!PROJECT_SECTORS.includes(sector)) {
    errors.sector = 'Select a valid project sector.'
  }

  if (!PROJECT_STATUSES.includes(projectStatus)) {
    errors.projectStatus = 'Select a valid architectural project status.'
  }

  if (location.length > 160) {
    errors.location = 'Location cannot exceed 160 characters.'
  }

  if (year && !ADMIN_PROJECT_YEAR_REGEX.test(year)) {
    errors.year = 'Enter a valid 4-digit year (e.g. 2026) or leave blank.'
  }

  const parsedSortOrder = Number(rawSortOrder)
  if (
    rawSortOrder === '' ||
    !Number.isFinite(parsedSortOrder) ||
    !Number.isInteger(parsedSortOrder) ||
    parsedSortOrder < -9999 ||
    parsedSortOrder > 999999
  ) {
    errors.sortOrder = 'Display order must be a whole number between -9999 and 999999.'
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    normalized: {
      title,
      slug,
      short_description: shortDescription,
      description,
      sector,
      services,
      location,
      year,
      project_status: projectStatus,
      featured,
      sort_order: Number.isInteger(parsedSortOrder) ? parsedSortOrder : 100,
    },
  }
}

function assertConfiguredClient() {
  if (!isSupabaseConfigured() || !supabase) {
    throw new Error('Studio database connection is not configured.')
  }
}

/**
 * Fetches accurate database-backed project counts and recent activity for `/admin`.
 */
export async function fetchAdminDashboardOverview({ signal } = {}) {
  assertConfiguredClient()

  const applySignal = (query) => (signal ? query.abortSignal(signal) : query)

  const countQuery = (applyFilter) => {
    let query = supabase.from('projects').select('id', { count: 'exact', head: true })
    if (typeof applyFilter === 'function') {
      query = applyFilter(query)
    }
    return applySignal(query)
  }

  const [
    totalRes,
    publishedRes,
    draftsRes,
    featuredRes,
    residentialRes,
    commercialRes,
    recentRes,
  ] = await Promise.all([
    countQuery(),
    countQuery((q) => q.eq('publication_status', 'Published')),
    countQuery((q) => q.eq('publication_status', 'Draft')),
    countQuery((q) => q.eq('featured', true)),
    countQuery((q) => q.eq('sector', 'Residential')),
    countQuery((q) => q.eq('sector', 'Commercial')),
    applySignal(
      supabase
        .from('projects')
        .select(ADMIN_DASHBOARD_RECENT_SELECT)
        .order('updated_at', { ascending: false })
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .limit(5)
    ),
  ])

  const firstError =
    totalRes.error ||
    publishedRes.error ||
    draftsRes.error ||
    featuredRes.error ||
    residentialRes.error ||
    commercialRes.error ||
    recentRes.error

  if (firstError) {
    if (isAbortError(firstError)) throw firstError
    throw new Error(mapAdminProjectError(firstError, 'Unable to load studio overview metrics.'))
  }

  return {
    stats: {
      total: totalRes.count ?? 0,
      published: publishedRes.count ?? 0,
      drafts: draftsRes.count ?? 0,
      featured: featuredRes.count ?? 0,
      residential: residentialRes.count ?? 0,
      commercial: commercialRes.count ?? 0,
    },
    recentProjects: (recentRes.data || []).map(normalizeAdminProject).filter(Boolean),
  }
}

/**
 * Fetches paginated, filtered, and sorted project records (including Drafts).
 */
export async function fetchAdminProjects({
  search = '',
  sector = 'all',
  projectStatus = 'all',
  publicationStatus = 'all',
  featured = 'all',
  sort = 'updated_desc',
  page = 1,
  pageSize = ADMIN_PROJECTS_PAGE_SIZE,
  signal,
} = {}) {
  assertConfiguredClient()

  const safePageSize = Math.min(Math.max(1, Number(pageSize) || ADMIN_PROJECTS_PAGE_SIZE), 50)
  const safePage = Math.max(1, Number(page) || 1)
  const from = (safePage - 1) * safePageSize
  const to = from + safePageSize - 1

  let query = supabase.from('projects').select(ADMIN_PROJECT_LIST_SELECT, { count: 'exact' })

  const sanitizedSearch = sanitizePostgrestSearch(search)
  if (sanitizedSearch) {
    const pattern = `%${sanitizedSearch}%`
    query = query.or(
      `title.ilike.${pattern},location.ilike.${pattern},slug.ilike.${pattern}`
    )
  }

  if (PROJECT_SECTORS.includes(sector)) {
    query = query.eq('sector', sector)
  }

  if (PROJECT_STATUSES.includes(projectStatus)) {
    query = query.eq('project_status', projectStatus)
  }

  if (PUBLICATION_STATUSES.includes(publicationStatus)) {
    query = query.eq('publication_status', publicationStatus)
  }

  if (featured === 'featured') {
    query = query.eq('featured', true)
  } else if (featured === 'standard') {
    query = query.eq('featured', false)
  }

  switch (sort) {
    case 'updated_asc':
      query = query
        .order('updated_at', { ascending: true })
        .order('title', { ascending: true })
        .order('id', { ascending: true })
      break
    case 'sort_asc':
      query = query
        .order('sort_order', { ascending: true })
        .order('updated_at', { ascending: false })
        .order('id', { ascending: true })
      break
    case 'title_asc':
      query = query.order('title', { ascending: true }).order('id', { ascending: true })
      break
    case 'year_desc':
      query = query
        .order('year', { ascending: false })
        .order('updated_at', { ascending: false })
        .order('id', { ascending: true })
      break
    case 'updated_desc':
    default:
      query = query
        .order('updated_at', { ascending: false })
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
      break
  }

  if (signal) {
    query = query.abortSignal(signal)
  }

  const { data, error, count } = await query.range(from, to)

  if (error) {
    if (isAbortError(error)) throw error
    throw new Error(mapAdminProjectError(error, 'Unable to load studio projects.'))
  }

  const totalCount = count ?? 0
  const totalPages = Math.max(1, Math.ceil(totalCount / safePageSize))

  return {
    projects: (data || []).map(normalizeAdminProject).filter(Boolean),
    totalCount,
    page: Math.min(safePage, totalPages),
    pageSize: safePageSize,
    totalPages,
  }
}

export async function fetchAdminProjectById(projectId, { signal } = {}) {
  assertConfiguredClient()
  const cleanId = cleanString(projectId)
  if (!cleanId) {
    throw new Error('A valid project identifier is required.')
  }

  let query = supabase
    .from('projects')
    .select(ADMIN_PROJECT_DETAIL_SELECT)
    .eq('id', cleanId)

  if (signal) {
    query = query.abortSignal(signal)
  }

  const { data, error } = await query.maybeSingle()

  if (error) {
    if (isAbortError(error)) throw error
    throw new Error(mapAdminProjectError(error, 'Unable to load project details.'))
  }

  if (!data) {
    return null
  }

  return normalizeAdminProject(data)
}

/**
 * Creates a new project strictly as `Draft` with an empty `cover_image` object.
 */
export async function createAdminDraftProject(input) {
  assertConfiguredClient()

  const validation = validateAdminProjectInput(input)
  if (!validation.valid) {
    const firstError = Object.values(validation.errors)[0]
    throw new Error(firstError || 'Please review the highlighted project fields.')
  }

  const payload = {
    ...validation.normalized,
    publication_status: 'Draft',
    cover_image: {},
  }

  const { data, error } = await supabase
    .from('projects')
    .insert(payload)
    .select(ADMIN_PROJECT_DETAIL_SELECT)
    .single()

  if (error) {
    throw new Error(mapAdminProjectError(error, 'Unable to create draft project.'))
  }

  const normalized = normalizeAdminProject(data)
  if (!normalized || !normalized.id || normalized.publicationStatus !== 'Draft') {
    throw new Error('Project was created, but the returned record could not be verified.')
  }

  return normalized
}

/**
 * Updates project metadata while preserving `publication_status` and `cover_image`.
 */
export async function updateAdminProject(projectId, input) {
  assertConfiguredClient()

  const cleanId = cleanString(projectId)
  if (!cleanId) {
    throw new Error('A valid project identifier is required.')
  }

  const validation = validateAdminProjectInput(input)
  if (!validation.valid) {
    const firstError = Object.values(validation.errors)[0]
    throw new Error(firstError || 'Please review the highlighted project fields.')
  }

  const { data, error } = await supabase
    .from('projects')
    .update(validation.normalized)
    .eq('id', cleanId)
    .select(ADMIN_PROJECT_DETAIL_SELECT)
    .maybeSingle()

  if (error) {
    throw new Error(mapAdminProjectError(error, 'Unable to save project changes.'))
  }

  if (!data) {
    throw new Error('Project record was not found or could not be updated.')
  }

  const normalized = normalizeAdminProject(data)
  if (!normalized || normalized.id !== cleanId) {
    throw new Error('Updated project response could not be normalized.')
  }

  return normalized
}

/**
 * Executes atomic database-side Draft deletion via RPC once migration
 * `002_atomic_draft_project_delete.sql` is approved, applied, and verified.
 * Never falls back to direct table DELETE.
 */
export async function deleteAdminDraftProject(projectId) {
  assertConfiguredClient()

  if (!ATOMIC_PROJECT_DELETION_ENABLED) {
    throw new Error(ATOMIC_DELETION_DISABLED_REASON)
  }

  const cleanId = cleanString(projectId)
  if (!cleanId || !ADMIN_PROJECT_UUID_REGEX.test(cleanId)) {
    throw new Error('A valid project UUID is required.')
  }

  const { data, error } = await supabase.rpc('delete_eligible_draft_project', {
    p_project_id: cleanId,
  })

  if (error) {
    throw new Error(mapAdminProjectError(error, 'Unable to delete draft project.'))
  }

  if (!data || typeof data !== 'object' || data.deleted !== true || cleanString(data.id) !== cleanId) {
    throw new Error('Project deletion completed, but the RPC confirmation could not be verified.')
  }

  return {
    deleted: true,
    id: cleanId,
    slug: cleanString(data.slug),
  }
}
