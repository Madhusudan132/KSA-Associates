import { createClient, type SupabaseClient, type User } from 'npm:@supabase/supabase-js@2.120.1'

export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const ALLOWED_MEDIA_TYPES = new Set([
  'Image',
  'Video',
  'Architectural Drawing',
  'Floor Plan',
  '3D Render',
])

export const IMAGE_MIME_FORMATS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
}

export const VIDEO_MIME_FORMATS: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
}

export const ALLOWED_IMAGE_FORMATS = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif'])
export const ALLOWED_VIDEO_FORMATS = new Set(['mp4', 'webm', 'mov'])

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024 // 10 MB (Cloudinary Free plan max image size)
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024 // 100 MB (Cloudinary Free plan max video size)
export const CLOUDINARY_API_TIMEOUT_MS = 15000
export const LEASE_MIN_REMAINING_SECONDS = 20
export const LEASE_EXTEND_SECONDS = 45

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-ksa-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
}

export function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
    },
  })
}

export function handleCors(req: Request): Response | null {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS })
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed.' }, 405)
  }
  return null
}

export interface CloudinaryEnv {
  cloudName: string
  apiKey: string
  apiSecret: string
}

export function getCloudinaryEnv(): CloudinaryEnv {
  const cloudName = (Deno.env.get('CLOUDINARY_CLOUD_NAME') || '').trim()
  const apiKey = (Deno.env.get('CLOUDINARY_API_KEY') || '').trim()
  const apiSecret = (Deno.env.get('CLOUDINARY_API_SECRET') || '').trim()

  if (!cloudName || !apiKey || !apiSecret) {
    throw new Error('Cloudinary server environment secrets are incomplete.')
  }

  return { cloudName, apiKey, apiSecret }
}

export function sanitizeDbError(
  error: { code?: string; message?: string; details?: string } | null | undefined,
  fallbackMessage = 'Database query failed.'
): { error: string; code: string | null; detail: string | null } {
  const code = typeof error?.code === 'string' && error.code.trim() ? error.code.trim() : null
  const rawMsg = typeof error?.message === 'string' ? error.message.trim() : ''
  const scrubbed = rawMsg
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer <REDACTED>')
    .replace(/\bsb_(?:secret|publishable)_[A-Za-z0-9_-]+/g, '<KEY_REDACTED>')
    .slice(0, 240)

  return {
    error: fallbackMessage,
    code,
    detail: scrubbed || null,
  }
}

export function getSupabaseClients(authHeader = '', requestApiKey = ''): {
  supabaseUrl: string
  anonKey: string
  serviceRoleKey: string
  userClient: SupabaseClient | null
  serviceClient: SupabaseClient | null
} {
  const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').trim()
  const anonKey = (Deno.env.get('SUPABASE_ANON_KEY') || '').trim() || requestApiKey.trim()
  const serviceRoleKey = (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '').trim()

  if (!supabaseUrl || !anonKey) {
    throw new Error('Supabase runtime environment configuration is incomplete.')
  }

  const userClient = authHeader
    ? createClient(supabaseUrl, anonKey, {
        global: { headers: { Authorization: authHeader } },
        auth: { persistSession: false, autoRefreshToken: false },
      })
    : null

  const serviceClient = serviceRoleKey
    ? createClient(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    : null

  return { supabaseUrl, anonKey, serviceRoleKey, userClient, serviceClient }
}

export interface AdminAuthResult {
  user: User
  userClient: SupabaseClient
  serviceClient: SupabaseClient | null
  adminEmail: string
  adminRole: string
}

export async function requireActiveAdmin(
  req: Request
): Promise<{ auth?: AdminAuthResult; errorResponse?: Response }> {
  const authHeader = (req.headers.get('Authorization') || '').trim()
  const requestApiKey = (req.headers.get('apikey') || '').trim()
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    return { errorResponse: jsonResponse({ error: 'Authentication required.' }, 401) }
  }

  const token = authHeader.slice(7).trim()
  if (!token || token.split('.').length !== 3) {
    return { errorResponse: jsonResponse({ error: 'Valid session token is required.' }, 401) }
  }

  let clients: ReturnType<typeof getSupabaseClients>
  try {
    clients = getSupabaseClients(authHeader, requestApiKey)
  } catch {
    return {
      errorResponse: jsonResponse({ error: 'Server authentication service is unavailable.' }, 500),
    }
  }

  if (!clients.userClient) {
    return { errorResponse: jsonResponse({ error: 'Authentication required.' }, 401) }
  }

  const {
    data: { user },
    error: userError,
  } = await clients.userClient.auth.getUser(token)

  if (userError || !user) {
    return {
      errorResponse: jsonResponse({ error: 'Invalid or expired authentication session.' }, 401),
    }
  }

  const [{ data: isAdminFlag, error: rpcError }, { data: adminRow, error: adminRowError }] =
    await Promise.all([
      clients.userClient.rpc('is_admin'),
      clients.userClient
        .from('admin_users')
        .select('user_id, email, role, is_active')
        .eq('user_id', user.id)
        .maybeSingle(),
    ])

  if (rpcError || adminRowError) {
    return {
      errorResponse: jsonResponse({ error: 'Unable to verify administrator privileges.' }, 403),
    }
  }

  if (
    isAdminFlag !== true ||
    !adminRow ||
    adminRow.user_id !== user.id ||
    adminRow.is_active !== true
  ) {
    return {
      errorResponse: jsonResponse(
        { error: 'Active studio administrator privileges are required.' },
        403
      ),
    }
  }

  return {
    auth: {
      user,
      userClient: clients.userClient,
      serviceClient: clients.serviceClient,
      adminEmail: adminRow.email,
      adminRole: adminRow.role,
    },
  }
}

export async function verifyTombstoneCronRequest(
  req: Request
): Promise<{ authorized: boolean; serviceClient: SupabaseClient | null; errorResponse?: Response }> {
  const providedSecret = (req.headers.get('x-ksa-cron-secret') || '').trim()
  const expectedSecret = (Deno.env.get('TOMBSTONE_RECONCILE_SECRET') || '').trim()

  if (!providedSecret || !expectedSecret) {
    return {
      authorized: false,
      serviceClient: null,
      errorResponse: jsonResponse({ error: 'Authentication required.' }, 401),
    }
  }

  const encoder = new TextEncoder()
  const [aHash, bHash] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(providedSecret)),
    crypto.subtle.digest('SHA-256', encoder.encode(expectedSecret)),
  ])
  const aBytes = new Uint8Array(aHash)
  const bBytes = new Uint8Array(bHash)
  let diff = aBytes.length ^ bBytes.length
  for (let i = 0; i < aBytes.length; i += 1) {
    diff |= aBytes[i] ^ bBytes[i]
  }
  if (diff !== 0) {
    return {
      authorized: false,
      serviceClient: null,
      errorResponse: jsonResponse({ error: 'Invalid cron reconciliation secret.' }, 403),
    }
  }

  try {
    const clients = getSupabaseClients('', '')
    if (!clients.serviceClient) {
      return {
        authorized: false,
        serviceClient: null,
        errorResponse: jsonResponse({ error: 'Server service client unavailable for cron reconciliation.' }, 500),
      }
    }
    return { authorized: true, serviceClient: clients.serviceClient }
  } catch {
    return {
      authorized: false,
      serviceClient: null,
      errorResponse: jsonResponse({ error: 'Server configuration unavailable for cron reconciliation.' }, 500),
    }
  }
}

export async function sha1Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input)
  const hashBuffer = await crypto.subtle.digest('SHA-1', data)
  const bytes = new Uint8Array(hashBuffer)
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

export async function sha1Base64Url8(input: string): Promise<string> {
  const data = new TextEncoder().encode(input)
  const hashBuffer = await crypto.subtle.digest('SHA-1', data)
  const bytes = new Uint8Array(hashBuffer)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i])
  }
  const base64 = btoa(binary)
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '').slice(0, 8)
}

export async function signCloudinaryParams(
  params: Record<string, string | number | boolean | undefined | null>,
  apiSecret: string
): Promise<string> {
  const excluded = new Set(['file', 'cloud_name', 'resource_type', 'api_key', 'signature'])
  const pairs = Object.keys(params)
    .filter((key) => !excluded.has(key) && params[key] !== undefined && params[key] !== null && params[key] !== '')
    .sort()
    .map((key) => `${key}=${String(params[key])}`)

  const toSign = `${pairs.join('&')}${apiSecret}`
  return sha1Hex(toSign)
}

export async function verifyCloudinaryResponseSignature(
  publicId: string,
  version: number | string,
  receivedSignature: string,
  apiSecret: string
): Promise<boolean> {
  if (!publicId || !version || !receivedSignature) return false
  const expected = await sha1Hex(`public_id=${publicId}&version=${String(version)}${apiSecret}`)
  if (expected.length !== receivedSignature.length) return false
  let diff = 0
  for (let i = 0; i < expected.length; i += 1) {
    diff |= expected.charCodeAt(i) ^ receivedSignature.charCodeAt(i)
  }
  return diff === 0
}

export async function cloudinaryAdminRequest(
  env: CloudinaryEnv,
  path: string,
  method = 'GET',
  timeoutMs = CLOUDINARY_API_TIMEOUT_MS
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const auth = btoa(`${env.apiKey}:${env.apiSecret}`)
  let res: Response
  try {
    res = await fetch(`https://api.cloudinary.com/v1_1/${env.cloudName}${path}`, {
      method,
      headers: {
        Authorization: `Basic ${auth}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === 'TimeoutError'
    return {
      ok: false,
      status: isTimeout ? 504 : 502,
      data: { error: isTimeout ? 'Cloudinary Admin API request timed out.' : 'Cloudinary Admin API request failed.' },
    }
  }

  let data: Record<string, unknown> = {}
  try {
    data = (await res.json()) as Record<string, unknown>
  } catch {
    data = {}
  }

  return { ok: res.ok, status: res.status, data }
}

export async function cloudinarySignedUploadCall(
  env: CloudinaryEnv,
  resourceType: 'image' | 'video' | 'raw',
  action: 'upload' | 'destroy' | 'rename' | 'explicit',
  fields: Record<string, string | number | boolean>,
  timeoutMs = CLOUDINARY_API_TIMEOUT_MS
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const timestamp = Math.floor(Date.now() / 1000)
  const signPayload = { ...fields, timestamp }
  const signature = await signCloudinaryParams(signPayload, env.apiSecret)

  const form = new FormData()
  for (const [key, val] of Object.entries(signPayload)) {
    form.append(key, String(val))
  }
  form.append('api_key', env.apiKey)
  form.append('signature', signature)

  let res: Response
  try {
    res = await fetch(
      `https://api.cloudinary.com/v1_1/${env.cloudName}/${resourceType}/${action}`,
      {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(timeoutMs),
      }
    )
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === 'TimeoutError'
    return {
      ok: false,
      status: isTimeout ? 504 : 502,
      data: { error: isTimeout ? 'Cloudinary mutation request timed out.' : 'Cloudinary mutation request failed.' },
    }
  }

  let data: Record<string, unknown> = {}
  try {
    data = (await res.json()) as Record<string, unknown>
  } catch {
    data = {}
  }

  return { ok: res.ok, status: res.status, data }
}

export async function buildSignedCloudinaryDeliveryUrl(
  env: CloudinaryEnv,
  options: {
    publicId: string
    resourceType: 'image' | 'video'
    deliveryType: 'upload' | 'authenticated' | 'private'
    format?: string
    version?: number | string | null
    transformation?: string
  }
): Promise<string> {
  const cleanPublicId = options.publicId.replace(/^\/+|\/+$/g, '')
  const cleanTransform = (options.transformation || '').replace(/^\/+|\/+$/g, '')
  const ext = options.format ? `.${options.format.replace(/^\./, '')}` : ''

  const pathToSign = [cleanTransform, `${cleanPublicId}${ext}`].filter(Boolean).join('/')
  const signatureSegment = `s--${await sha1Base64Url8(`${pathToSign}${env.apiSecret}`)}--`
  const versionSegment =
    options.version && Number(options.version) > 0 ? `v${Math.round(Number(options.version))}` : ''

  const segments = [
    `https://res.cloudinary.com/${env.cloudName}`,
    options.resourceType,
    options.deliveryType,
    signatureSegment,
    cleanTransform,
    versionSegment,
    `${cleanPublicId}${ext}`,
  ].filter(Boolean)

  return segments.join('/')
}

export function buildPublicCloudinaryUrl(
  cloudName: string,
  options: {
    publicId: string
    resourceType: 'image' | 'video'
    format?: string
    version?: number | string | null
    transformation?: string
  }
): string {
  const cleanPublicId = options.publicId.replace(/^\/+|\/+$/g, '')
  const cleanTransform = (options.transformation || '').replace(/^\/+|\/+$/g, '')
  const ext = options.format ? `.${options.format.replace(/^\./, '')}` : ''
  const versionSegment =
    options.version && Number(options.version) > 0 ? `v${Math.round(Number(options.version))}` : ''

  return [
    `https://res.cloudinary.com/${cloudName}`,
    options.resourceType,
    'upload',
    cleanTransform,
    versionSegment,
    `${cleanPublicId}${ext}`,
  ]
    .filter(Boolean)
    .join('/')
}

export function isOwnedProjectPublicId(publicId: string, projectId: string): boolean {
  if (!publicId || !UUID_REGEX.test(projectId)) return false
  const prefix = `ksa/projects/${projectId.toLowerCase()}/`
  return (
    publicId.startsWith(prefix) &&
    !publicId.includes('..') &&
    /^[a-zA-Z0-9/_-]+$/.test(publicId)
  )
}

export function extractMediaAssetKey(publicId: string | null | undefined, fallbackId = ''): string {
  const raw = typeof publicId === 'string' ? publicId.trim() : ''
  if (raw) {
    const segs = raw.split('/').filter(Boolean)
    const last = segs[segs.length - 1]
    if (last && /^[a-zA-Z0-9_-]+$/.test(last)) return last
  }
  const cleanFallback = String(fallbackId || '').replace(/[^a-zA-Z0-9_-]/g, '')
  return cleanFallback || crypto.randomUUID()
}

export function deriveDraftPublicId(
  projectId: string,
  currentPublicId: string | null | undefined,
  existingDraftPublicId: string | null | undefined,
  fallbackId = ''
): string {
  const pidLower = projectId.toLowerCase()
  const existing = typeof existingDraftPublicId === 'string' ? existingDraftPublicId.trim() : ''
  if (existing && isOwnedProjectPublicId(existing, projectId) && !existing.includes('/pub/')) {
    return existing
  }
  const cur = typeof currentPublicId === 'string' ? currentPublicId.trim() : ''
  if (cur && isOwnedProjectPublicId(cur, projectId) && !cur.includes('/pub/')) {
    return cur
  }
  const key = extractMediaAssetKey(cur || existing, fallbackId)
  return `ksa/projects/${pidLower}/draft/${key}`
}

export function derivePublishedPublicId(
  projectId: string,
  generationToken: string,
  draftOrCurrentPublicId: string,
  fallbackId = ''
): string {
  const pidLower = projectId.toLowerCase()
  const key = extractMediaAssetKey(draftOrCurrentPublicId, fallbackId)
  const safeToken = generationToken.replace(/[^a-zA-Z0-9_-]/g, '')
  return `ksa/projects/${pidLower}/pub/${safeToken}/${key}`
}

export function mergeRetiredPublicIds(
  existing: unknown,
  ...candidates: Array<string | null | undefined>
): string[] {
  const set = new Set<string>()
  if (Array.isArray(existing)) {
    for (const item of existing) {
      if (typeof item === 'string' && item.trim()) set.add(item.trim())
    }
  }
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim() && c.includes('/pub/')) {
      set.add(c.trim())
    }
  }
  return Array.from(set).slice(-50)
}

export async function assertOperationLeaseWithMargin(
  userClient: SupabaseClient,
  projectId: string,
  operationId: string,
  minRemainingSeconds = LEASE_MIN_REMAINING_SECONDS,
  extendSeconds = LEASE_EXTEND_SECONDS
): Promise<{ held: boolean; error: string; remainingSeconds: number | null }> {
  const { data: firstData, error: rpcErr } = await userClient.rpc(
    'assert_project_publication_op_held',
    {
      p_project_id: projectId,
      p_operation_id: operationId,
      p_extend_seconds: 0,
    }
  )

  if (!rpcErr && firstData && typeof firstData === 'object') {
    const rawRemaining =
      typeof (firstData as Record<string, unknown>).remainingSeconds === 'number'
        ? Number((firstData as Record<string, unknown>).remainingSeconds)
        : (firstData as Record<string, unknown>).lockExpiresAt
          ? (new Date(String((firstData as Record<string, unknown>).lockExpiresAt)).getTime() - Date.now()) / 1000
          : minRemainingSeconds

    if (rawRemaining >= minRemainingSeconds) {
      return { held: true, error: '', remainingSeconds: rawRemaining }
    }

    // Attempt fenced renewal only while lock is still legitimately held
    const { data: extData, error: extErr } = await userClient.rpc(
      'assert_project_publication_op_held',
      {
        p_project_id: projectId,
        p_operation_id: operationId,
        p_extend_seconds: Math.max(minRemainingSeconds, extendSeconds),
      }
    )

    if (extErr || !extData || (extData as Record<string, unknown>).held !== true) {
      return {
        held: false,
        error:
          extErr?.message ||
          'Operation lease could not be renewed with sufficient safety margin before external mutation.',
        remainingSeconds: 0,
      }
    }

    const renewedRemaining = Number(
      (extData as Record<string, unknown>).remainingSeconds ?? extendSeconds
    )
    if (renewedRemaining < minRemainingSeconds) {
      return {
        held: false,
        error: 'Operation lease remaining window below minimum mutation safety margin.',
        remainingSeconds: renewedRemaining,
      }
    }

    return { held: true, error: '', remainingSeconds: renewedRemaining }
  }

  // Fail CLOSED when security-critical lease guard RPC is missing (no insecure JS fallback)
  if (rpcErr && (rpcErr.code === '42883' || rpcErr.code === 'PGRST202')) {
    return {
      held: false,
      error:
        'Required database lease-guard RPC (Migration 005/006) is missing; aborting external Cloudinary mutation.',
      remainingSeconds: 0,
    }
  }

  return {
    held: false,
    error: rpcErr?.message || 'Stale or expired worker fenced before external Cloudinary mutation.',
    remainingSeconds: 0,
  }
}

export function checkMutationMaintenanceGate(): Response | null {
  const raw = (
    Deno.env.get('KSA_CMS_MUTATION_MAINTENANCE') ||
    Deno.env.get('MAINTENANCE_MODE') ||
    ''
  )
    .trim()
    .toLowerCase()
  if (raw === 'true' || raw === '1' || raw === 'yes') {
    return jsonResponse(
      {
        ok: false,
        maintenance: true,
        error: 'Studio CMS mutations are temporarily paused for a scheduled security maintenance rollout.',
      },
      503
    )
  }
  return null
}

export interface BucketInventoryResult {
  ok: boolean
  publicIds: string[]
  error: string
}

export async function listAllCloudinaryBucketResources(
  env: CloudinaryEnv,
  resourceType: 'image' | 'video',
  deliveryType: 'authenticated' | 'upload',
  prefix: string,
  projectId: string,
  { maxPages = 20, deadlineMs = Date.now() + 40000 }: { maxPages?: number; deadlineMs?: number } = {}
): Promise<BucketInventoryResult> {
  const publicIds: string[] = []
  let nextCursor = ''

  for (let page = 0; page < maxPages; page += 1) {
    if (Date.now() >= deadlineMs) {
      return {
        ok: false,
        publicIds,
        error: `${resourceType}/${deliveryType}:deadline_exceeded`,
      }
    }

    const qs = nextCursor
      ? `prefix=${encodeURIComponent(prefix)}&max_results=100&next_cursor=${encodeURIComponent(nextCursor)}`
      : `prefix=${encodeURIComponent(prefix)}&max_results=100`

    const res = await cloudinaryAdminRequest(
      env,
      `/resources/${resourceType}/${deliveryType}?${qs}`
    )

    if (!res.ok) {
      if (res.status === 404 && page === 0) {
        return { ok: true, publicIds: [], error: '' }
      }
      return {
        ok: false,
        publicIds,
        error: `${resourceType}/${deliveryType}:http_${res.status}`,
      }
    }

    if (!res.data || typeof res.data !== 'object' || !Array.isArray(res.data.resources)) {
      return {
        ok: false,
        publicIds,
        error: `${resourceType}/${deliveryType}:malformed_inventory_response`,
      }
    }

    for (const item of res.data.resources as Array<Record<string, unknown>>) {
      const pid = typeof item?.public_id === 'string' ? item.public_id.trim() : ''
      if (!pid || !isOwnedProjectPublicId(pid, projectId)) {
        return {
          ok: false,
          publicIds,
          error: `${resourceType}/${deliveryType}:unowned_or_invalid_public_id`,
        }
      }
      publicIds.push(pid)
    }

    nextCursor =
      typeof res.data.next_cursor === 'string' ? res.data.next_cursor.trim() : ''
    if (!nextCursor) {
      return { ok: true, publicIds, error: '' }
    }
  }

  return {
    ok: false,
    publicIds,
    error: `${resourceType}/${deliveryType}:pagination_limit_exceeded`,
  }
}

export async function sweepAndVerifyProjectBuckets(
  env: CloudinaryEnv,
  projectId: string,
  {
    performDestroy = true,
    ensureLeaseFn = null,
    deadlineMs = Date.now() + 40000,
    maxRequests = 120,
  }: {
    performDestroy?: boolean
    ensureLeaseFn?: (() => Promise<Response | null>) | null
    deadlineMs?: number
    maxRequests?: number
  } = {}
): Promise<{
  ok: boolean
  fencedResponse: Response | null
  destroyedCount: number
  remainingAssets: number
  failedPublicIds: string[]
  errors: string[]
}> {
  const prefix = `ksa/projects/${projectId.toLowerCase()}/`
  const buckets: Array<{ resourceType: 'image' | 'video'; deliveryType: 'authenticated' | 'upload' }> = [
    { resourceType: 'image', deliveryType: 'authenticated' },
    { resourceType: 'image', deliveryType: 'upload' },
    { resourceType: 'video', deliveryType: 'authenticated' },
    { resourceType: 'video', deliveryType: 'upload' },
  ]

  let destroyedCount = 0
  let requestCount = 0
  const failedPublicIds: string[] = []
  const errors: string[] = []

  if (performDestroy) {
    for (const bucket of buckets) {
      if (Date.now() >= deadlineMs || requestCount >= maxRequests) {
        errors.push('sweep_budget_exceeded')
        break
      }
      if (ensureLeaseFn) {
        const fenceResp = await ensureLeaseFn()
        if (fenceResp) {
          return {
            ok: false,
            fencedResponse: fenceResp,
            destroyedCount,
            remainingAssets: -1,
            failedPublicIds,
            errors: ['fenced_before_sweep'],
          }
        }
      }

      const listed = await listAllCloudinaryBucketResources(
        env,
        bucket.resourceType,
        bucket.deliveryType,
        prefix,
        projectId,
        { deadlineMs }
      )
      requestCount += 1
      if (!listed.ok) {
        errors.push(listed.error)
        continue
      }

      for (const pid of listed.publicIds) {
        if (Date.now() >= deadlineMs || requestCount >= maxRequests) {
          errors.push('destroy_budget_exceeded')
          break
        }
        if (ensureLeaseFn) {
          const innerFence = await ensureLeaseFn()
          if (innerFence) {
            return {
              ok: false,
              fencedResponse: innerFence,
              destroyedCount,
              remainingAssets: -1,
              failedPublicIds,
              errors: ['fenced_during_destroy'],
            }
          }
        }

        const delRes = await cloudinarySignedUploadCall(env, bucket.resourceType, 'destroy', {
          public_id: pid,
          type: bucket.deliveryType,
          invalidate: true,
        })
        requestCount += 1
        const appResult = String(delRes.data?.result || '')
        if (!delRes.ok || (appResult !== 'ok' && appResult !== 'not found')) {
          failedPublicIds.push(pid)
          errors.push(`destroy_failed:${bucket.resourceType}/${bucket.deliveryType}:${appResult || delRes.status}`)
        } else {
          destroyedCount += 1
        }
      }
    }
  }

  // Fresh post-delete complete 4-bucket paginated inventory verification (destroy OK is never sufficient by itself)
  let remainingAssets = 0
  for (const bucket of buckets) {
    if (Date.now() >= deadlineMs || requestCount >= maxRequests) {
      errors.push(`verify_budget_exceeded:${bucket.resourceType}/${bucket.deliveryType}`)
      remainingAssets += 1
      continue
    }
    const verifyListed = await listAllCloudinaryBucketResources(
      env,
      bucket.resourceType,
      bucket.deliveryType,
      prefix,
      projectId,
      { deadlineMs }
    )
    requestCount += 1
    if (!verifyListed.ok) {
      errors.push(`verify_${verifyListed.error}`)
      remainingAssets += 1
      continue
    }
    remainingAssets += verifyListed.publicIds.length
    for (const remPid of verifyListed.publicIds) {
      if (!failedPublicIds.includes(remPid)) failedPublicIds.push(remPid)
    }
  }

  return {
    ok: remainingAssets === 0 && errors.length === 0 && failedPublicIds.length === 0,
    fencedResponse: null,
    destroyedCount,
    remainingAssets,
    failedPublicIds,
    errors,
  }
}

export function buildCanonicalMediaUrls(
  cloudName: string,
  options: {
    publicId: string
    resourceType: 'image' | 'video'
    deliveryType: 'authenticated' | 'upload'
    format: string
    version: number
  }
) {
  const ext = options.format ? `.${options.format.replace(/^\./, '')}` : ''
  const vSeg = options.version > 0 ? `v${options.version}` : 'v1'

  if (options.deliveryType === 'upload') {
    const url = buildPublicCloudinaryUrl(cloudName, {
      publicId: options.publicId,
      resourceType: options.resourceType,
      format: options.format,
      version: options.version,
    })
    const posterUrl =
      options.resourceType === 'video'
        ? buildPublicCloudinaryUrl(cloudName, {
            publicId: options.publicId,
            resourceType: 'video',
            format: 'jpg',
            version: options.version,
            transformation: 'so_1,f_jpg,q_auto,w_1200,c_limit',
          })
        : ''
    return {
      url,
      thumbnailUrl: options.resourceType === 'video' ? posterUrl : url,
      posterUrl,
    }
  }

  const baseUrl = `https://res.cloudinary.com/${cloudName}/${options.resourceType}/authenticated/${vSeg}/${options.publicId}${ext}`
  const posterUrl =
    options.resourceType === 'video'
      ? `https://res.cloudinary.com/${cloudName}/video/authenticated/so_1,f_jpg,q_auto,w_1200,c_limit/${vSeg}/${options.publicId}.jpg`
      : ''
  return {
    url: baseUrl,
    thumbnailUrl: options.resourceType === 'video' ? posterUrl : baseUrl,
    posterUrl,
  }
}
