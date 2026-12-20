/**
 * Shared Response Contract & URL Validation for Publication Visibility Sync
 *
 * Used uniformly by:
 * - frontend/src/services/adminMediaService.js
 * - frontend/src/components/admin/AdminMediaManager.jsx
 * - db-verification/verify_phase12_5_e2e.mjs
 *
 * Security & correctness invariants:
 * - Never treats HTTP 200 alone as application-level publication success.
 * - Requires explicit `ok === true`, `mediaDeliveryPending === false`,
 *   `partialFailure !== true`, and `publicationStatus === targetStatus`.
 * - Never falsely claims Draft privacy unless `assetsLockedToDraft === true`.
 * - Rejects empty, undefined, or malformed URLs before any `fetch()` call.
 */

const VALID_PUBLICATION_STATUSES = new Set(['Draft', 'Published'])
const VALID_MEDIA_VISIBILITY_STATES = new Set([
  'public',
  'authenticated',
  'pending_rollback',
  'mixed_or_exposed',
])

export function validateHttpUrl(value, label = 'url') {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return {
      valid: false,
      label,
      url: '',
      reason: 'missing',
      error: `Missing required media URL for ${label}.`,
    }
  }

  const trimmed = value.trim()
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return {
        valid: false,
        label,
        url: '',
        reason: 'invalid_protocol',
        error: `Unsupported URL protocol "${parsed.protocol}" for ${label}.`,
      }
    }
    return {
      valid: true,
      label,
      url: trimmed,
      reason: null,
      error: '',
    }
  } catch {
    return {
      valid: false,
      label,
      url: '',
      reason: 'invalid_url',
      error: `Invalid URL format for ${label}: "${trimmed.slice(0, 120)}".`,
    }
  }
}

export function extractAndValidatePublicProjectMedia(anonProject, mediaIds = {}) {
  const { imageId = '', drawingId = '', videoId = '' } = mediaIds

  if (!anonProject || typeof anonProject !== 'object') {
    return {
      valid: false,
      missingProject: true,
      projectStatus: null,
      missingFields: ['project'],
      invalidUrls: [],
      urls: [],
      error: 'Project is not visible via anonymous REST query (remains Draft or inaccessible).',
    }
  }

  const projectStatus = VALID_PUBLICATION_STATUSES.has(anonProject.publication_status)
    ? anonProject.publication_status
    : null

  if (projectStatus !== 'Published') {
    return {
      valid: false,
      missingProject: false,
      projectStatus,
      missingFields: ['publication_status'],
      invalidUrls: [],
      urls: [],
      error: `Anonymous project publication_status is "${anonProject.publication_status ?? 'undefined'}", expected "Published".`,
    }
  }

  const mediaRows = Array.isArray(anonProject.media) ? anonProject.media : []
  const imgRow = mediaRows.find((x) => x.id === imageId)
  const drawRow = mediaRows.find((x) => x.id === drawingId)
  const vidRow = mediaRows.find((x) => x.id === videoId)

  const candidates = []
  if (imgRow?.url) {
    candidates.push({ label: 'origImg', rawUrl: imgRow.url })
    candidates.push({
      label: 'xfImg',
      rawUrl: imgRow.url.includes('/upload/')
        ? imgRow.url.replace('/upload/', '/upload/f_auto,q_auto,w_960,c_limit/')
        : '',
    })
  } else {
    candidates.push({ label: 'origImg', rawUrl: imgRow?.url ?? '' })
    candidates.push({ label: 'xfImg', rawUrl: '' })
  }

  if (drawRow?.url) {
    candidates.push({
      label: 'xfDraw',
      rawUrl: drawRow.url.includes('/upload/')
        ? drawRow.url.replace('/upload/', '/upload/f_auto,q_90,w_1600,c_limit/')
        : '',
    })
  } else {
    candidates.push({ label: 'xfDraw', rawUrl: drawRow?.url ?? '' })
  }

  candidates.push({ label: 'vid', rawUrl: vidRow?.url ?? '' })
  candidates.push({ label: 'poster', rawUrl: vidRow?.poster_url ?? '' })

  const missingFields = []
  const invalidUrls = []
  const urls = []

  for (const c of candidates) {
    const check = validateHttpUrl(c.rawUrl, c.label)
    if (!check.valid) {
      if (check.reason === 'missing') {
        missingFields.push(c.label)
      } else {
        invalidUrls.push({ label: c.label, reason: check.reason, error: check.error })
      }
    } else {
      urls.push({ label: c.label, url: check.url })
    }
  }

  const valid = missingFields.length === 0 && invalidUrls.length === 0 && urls.length === 5
  const errorParts = []
  if (missingFields.length > 0) errorParts.push(`missing=[${missingFields.join(',')}]`)
  if (invalidUrls.length > 0) errorParts.push(`invalid=[${invalidUrls.map((x) => x.label).join(',')}]`)

  return {
    valid,
    missingProject: false,
    projectStatus,
    missingFields,
    invalidUrls,
    urls,
    error: errorParts.length > 0 ? `Invalid public media payload: ${errorParts.join('; ')}` : '',
  }
}

export function normalizeVisibilitySyncResponse({
  httpStatus = 200,
  httpOk = true,
  data = {},
  targetStatus = 'Published',
  timedOut = false,
  transportError = '',
} = {}) {
  const payload = data && typeof data === 'object' && !Array.isArray(data) ? data : {}
  const cleanTarget = targetStatus === 'Published' ? 'Published' : 'Draft'

  const rawPubStatus = payload.publicationStatus ?? payload.publication_status
  const publicationStatus = VALID_PUBLICATION_STATUSES.has(rawPubStatus) ? rawPubStatus : null
  const publicationGeneration =
    Number.isFinite(Number(payload.publicationGeneration)) && Number(payload.publicationGeneration) >= 0
      ? Math.round(Number(payload.publicationGeneration))
      : null
  const generationToken =
    typeof payload.generationToken === 'string' && payload.generationToken.trim()
      ? payload.generationToken.trim()
      : null
  const operationId =
    typeof payload.operationId === 'string' && payload.operationId.trim()
      ? payload.operationId.trim()
      : null

  const appOk = payload.ok === true
  const mediaDeliveryPending = payload.mediaDeliveryPending === true
  const partialFailure = payload.partialFailure === true
  const compensatedToDraft = payload.compensatedToDraft === true
  const assetsLockedToDraft = payload.assetsLockedToDraft === true
  const originVerified = payload.originVerified === true
  const idempotent = payload.idempotent === true || payload.idempotentReplay === true
  const conflict = payload.conflict === true || Number(httpStatus) === 409
  const fenced = payload.fenced === true

  const mediaVisibilityState = VALID_MEDIA_VISIBILITY_STATES.has(payload.mediaVisibilityState)
    ? payload.mediaVisibilityState
    : assetsLockedToDraft
      ? 'authenticated'
      : publicationStatus === 'Published' && appOk
        ? 'public'
        : 'unknown'

  const pendingUrls = Array.isArray(payload.pendingUrls)
    ? payload.pendingUrls.filter((u) => typeof u === 'string' && u.trim().length > 0)
    : []
  const pendingDetails = Array.isArray(payload.pendingDetails) ? payload.pendingDetails : []
  const failedAssets = Array.isArray(payload.failedAssets) ? payload.failedAssets : []
  const verifiedAssets = Array.isArray(payload.verifiedAssets) ? payload.verifiedAssets : []

  const serverError =
    typeof payload.error === 'string' && payload.error.trim().length > 0
      ? payload.error.trim()
      : ''

  if (timedOut) {
    return {
      outcome: 'timeout',
      retryable: true,
      httpStatus: Number(httpStatus) || 0,
      httpOk: false,
      appOk: false,
      isPublished: false,
      isUnpublished: false,
      publicationStatus,
      mediaDeliveryPending: false,
      partialFailure: false,
      compensatedToDraft: false,
      assetsLockedToDraft: false,
      mediaVisibilityState: 'unknown',
      originVerified: false,
      transitionedCount: 0,
      invalidationStatus: 'unknown',
      pendingUrls: [],
      pendingDetails: [],
      failedAssets: [],
      verifiedAssets: [],
      error: transportError || 'Visibility synchronization request timed out before completion.',
      raw: payload,
    }
  }

  if (transportError || !httpOk || Number(httpStatus) === 0) {
    const code = Number(httpStatus) || 0
    const outcome =
      code === 409
        ? 'conflict'
        : code === 502 || partialFailure
          ? 'partial_failure'
          : 'http_error'

    return {
      outcome,
      retryable: code === 409 || code === 502 || code === 503 || code === 504 || code === 0,
      httpStatus: code,
      httpOk: Boolean(httpOk),
      appOk: false,
      isPublished: false,
      isUnpublished: false,
      publicationStatus,
      publicationGeneration,
      generationToken,
      operationId,
      idempotent,
      conflict,
      fenced,
      mediaDeliveryPending,
      partialFailure: partialFailure || outcome === 'partial_failure',
      compensatedToDraft,
      assetsLockedToDraft,
      mediaVisibilityState,
      originVerified,
      transitionedCount: Number(payload.transitionedCount) || 0,
      invalidationStatus: typeof payload.invalidationStatus === 'string' ? payload.invalidationStatus : 'unknown',
      pendingUrls,
      pendingDetails,
      failedAssets,
      verifiedAssets,
      error:
        transportError ||
        serverError ||
        `Visibility synchronization failed with HTTP ${code || 'network error'}.`,
      raw: payload,
    }
  }

  // HTTP 2xx path — MUST still validate application contract explicitly
  if (cleanTarget === 'Published') {
    if (appOk && !mediaDeliveryPending && !partialFailure && publicationStatus === 'Published') {
      return {
        outcome: 'published',
        retryable: false,
        httpStatus: Number(httpStatus),
        httpOk: true,
        appOk: true,
        isPublished: true,
        isUnpublished: false,
        publicationStatus: 'Published',
        publicationGeneration,
        generationToken,
        operationId,
        idempotent,
        conflict: false,
        fenced: false,
        mediaDeliveryPending: false,
        partialFailure: false,
        compensatedToDraft: false,
        assetsLockedToDraft: false,
        mediaVisibilityState: 'public',
        originVerified,
        transitionedCount: Number(payload.transitionedCount) || 0,
        invalidationStatus: 'public',
        pendingUrls: [],
        pendingDetails: [],
        failedAssets: [],
        verifiedAssets,
        coverImage: payload.coverImage ?? null,
        error: '',
        raw: payload,
      }
    }

    if (mediaDeliveryPending) {
      return {
        outcome: 'pending',
        retryable: true,
        httpStatus: Number(httpStatus),
        httpOk: true,
        appOk: false,
        isPublished: false,
        isUnpublished: false,
        publicationStatus: publicationStatus || 'Draft',
        mediaDeliveryPending: true,
        partialFailure: false,
        compensatedToDraft,
        assetsLockedToDraft,
        mediaVisibilityState,
        originVerified,
        transitionedCount: Number(payload.transitionedCount) || 0,
        invalidationStatus: 'pending',
        pendingUrls,
        pendingDetails,
        failedAssets,
        verifiedAssets,
        coverImage: payload.coverImage ?? null,
        error:
          serverError ||
          (assetsLockedToDraft
            ? `Public CDN delivery is still clearing prior cache (${pendingUrls.length || pendingDetails.length || 1} URL(s)); media was compensated back to Draft private storage.`
            : `Public CDN delivery is still pending (${pendingUrls.length || pendingDetails.length || 1} URL(s)) and one or more assets may still be in public storage.`),
        raw: payload,
      }
    }

    const reason =
      serverError ||
      (!publicationStatus
        ? 'Response omitted required publicationStatus field.'
        : !appOk
          ? 'Edge Function returned ok=false without confirming publication.'
          : partialFailure
            ? 'Partial asset transition failure prevented publication.'
            : `Unexpected publicationStatus "${publicationStatus}" for target "Published".`)

    return {
      outcome: partialFailure ? 'partial_failure' : 'invalid_response',
      retryable: true,
      httpStatus: Number(httpStatus),
      httpOk: true,
      appOk: false,
      isPublished: false,
      isUnpublished: false,
      publicationStatus,
      mediaDeliveryPending: false,
      partialFailure,
      compensatedToDraft,
      assetsLockedToDraft,
      mediaVisibilityState,
      originVerified,
      transitionedCount: Number(payload.transitionedCount) || 0,
      invalidationStatus: 'unknown',
      pendingUrls,
      pendingDetails,
      failedAssets,
      verifiedAssets,
      coverImage: payload.coverImage ?? null,
      error: reason,
      raw: payload,
    }
  }

  // cleanTarget === 'Draft'
  if (appOk && !partialFailure && publicationStatus === 'Draft') {
    const invalidationStatus =
      typeof payload.invalidationStatus === 'string' ? payload.invalidationStatus : 'purged'
    return {
      outcome: 'unpublished',
      retryable: false,
      httpStatus: Number(httpStatus),
      httpOk: true,
      appOk: true,
      isPublished: false,
      isUnpublished: true,
      publicationStatus: 'Draft',
      publicationGeneration,
      generationToken: null,
      operationId,
      idempotent,
      conflict: false,
      fenced: false,
      mediaDeliveryPending: false,
      partialFailure: false,
      compensatedToDraft: false,
      assetsLockedToDraft: originVerified || assetsLockedToDraft,
      mediaVisibilityState: originVerified || assetsLockedToDraft ? 'authenticated' : 'unknown',
      originVerified,
      transitionedCount: Number(payload.transitionedCount) || 0,
      invalidationStatus,
      pendingUrls,
      pendingDetails,
      failedAssets: [],
      verifiedAssets,
      coverImage: payload.coverImage ?? null,
      error: '',
      raw: payload,
    }
  }

  const draftError =
    serverError ||
    (!publicationStatus
      ? 'Response omitted required publicationStatus field.'
      : !appOk
        ? 'Edge Function returned ok=false during unpublish.'
        : `Unexpected publicationStatus "${publicationStatus}" for target "Draft".`)

  return {
    outcome: partialFailure ? 'partial_failure' : 'invalid_response',
    retryable: true,
    httpStatus: Number(httpStatus),
    httpOk: true,
    appOk: false,
    isPublished: false,
    isUnpublished: false,
    publicationStatus,
    mediaDeliveryPending: false,
    partialFailure,
    compensatedToDraft,
    assetsLockedToDraft,
    mediaVisibilityState,
    originVerified,
    transitionedCount: Number(payload.transitionedCount) || 0,
    invalidationStatus: typeof payload.invalidationStatus === 'string' ? payload.invalidationStatus : 'unknown',
    pendingUrls,
    pendingDetails,
    failedAssets,
    verifiedAssets,
    coverImage: payload.coverImage ?? null,
    error: draftError,
    raw: payload,
  }
}
