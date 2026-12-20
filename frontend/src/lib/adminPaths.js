export const ADMIN_LOGIN_PATH = '/admin/login'
export const ADMIN_HOME_PATH = '/admin'
export const ADMIN_PROJECTS_PATH = '/admin/projects'
export const ADMIN_PROJECTS_NEW_PATH = '/admin/projects/new'

export function buildAdminProjectEditPath(projectId) {
  return `/admin/projects/${encodeURIComponent(String(projectId || '').trim())}/edit`
}

export const ADMIN_NAVIGATION_ITEMS = [
  {
    id: 'dashboard',
    label: 'Dashboard',
    path: ADMIN_HOME_PATH,
    available: true,
    statusLabel: 'Active',
    description: 'Studio overview, project counts, and recent activity',
  },
  {
    id: 'projects',
    label: 'Projects',
    path: ADMIN_PROJECTS_PATH,
    available: true,
    statusLabel: 'Active',
    description: 'Create, search, filter, and edit studio project records',
  },
  {
    id: 'media',
    label: 'Media Library',
    path: null,
    available: false,
    statusLabel: 'In Project Editor',
    description: 'Cloudinary uploads, ordering & draft preview live inside each project editor',
  },
  {
    id: 'inquiries',
    label: 'Inquiries',
    path: null,
    available: false,
    statusLabel: 'Phase 15',
    description: 'Client project enquiries & review workflow',
  },
  {
    id: 'settings',
    label: 'Settings',
    path: null,
    available: false,
    statusLabel: 'Future',
    description: 'Studio preferences & workspace configuration',
  },
]

const STATIC_PERMITTED_ADMIN_ROUTES = new Set([
  ADMIN_HOME_PATH,
  ADMIN_PROJECTS_PATH,
  ADMIN_PROJECTS_NEW_PATH,
])

const EDIT_ROUTE_PATTERN = /^\/admin\/projects\/[A-Za-z0-9-]{1,64}\/edit$/

/**
 * Validates any redirect target strictly as an internal permitted admin path
 * to prevent open redirects or login redirect loops.
 */
export function resolveSafeAdminRedirect(candidate, fallback = ADMIN_HOME_PATH) {
  let rawPath = ''

  if (typeof candidate === 'string') {
    rawPath = candidate.trim()
  } else if (candidate && typeof candidate === 'object' && typeof candidate.pathname === 'string') {
    const search = typeof candidate.search === 'string' ? candidate.search : ''
    const hash = typeof candidate.hash === 'string' ? candidate.hash : ''
    rawPath = `${candidate.pathname}${search}${hash}`.trim()
  }

  if (!rawPath || !rawPath.startsWith('/') || rawPath.startsWith('//') || rawPath.includes('\\')) {
    return fallback
  }

  if (/[\r\n\t\0]/.test(rawPath)) {
    return fallback
  }

  try {
    const parsed = new URL(rawPath, 'https://ksa.internal')
    if (parsed.origin !== 'https://ksa.internal') {
      return fallback
    }

    const normalizedPath =
      parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, '') : parsed.pathname

    if (normalizedPath === ADMIN_LOGIN_PATH || normalizedPath.startsWith(`${ADMIN_LOGIN_PATH}/`)) {
      return fallback
    }

    const isPermitted =
      STATIC_PERMITTED_ADMIN_ROUTES.has(normalizedPath) || EDIT_ROUTE_PATTERN.test(normalizedPath)

    if (!isPermitted) {
      return fallback
    }

    return `${normalizedPath}${parsed.search}${parsed.hash}`
  } catch {
    return fallback
  }
}
