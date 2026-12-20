/**
 * Administrative Cloudinary Media Management Service (Phase 12.2 / 12.3)
 *
 * Security invariants:
 * - Never embeds Cloudinary API secrets or Supabase service-role keys.
 * - Never uses unsigned upload presets.
 * - Uses server-signed parameters via Supabase Edge Functions gated by active `is_admin()`.
 * - All Draft (`authenticated`) media previews are fetched exclusively via signed delivery URLs.
 */

import { isSupabaseConfigured, supabase } from '../lib/supabaseClient'
import { normalizeVisibilitySyncResponse } from '../lib/visibilitySyncContract'
import { ADMIN_PROJECT_UUID_REGEX } from './adminProjectsService'
import { MEDIA_TYPES } from './projectsService'

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024

export const ACCEPTED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/avif',
])

export const ACCEPTED_VIDEO_MIME_TYPES = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
])

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif'])
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov'])

function cleanString(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback
}

function getExtension(name) {
  const parts = cleanString(name).toLowerCase().split('.')
  return parts.length >= 2 ? parts[parts.length - 1] : ''
}

function assertConfigured() {
  if (!isSupabaseConfigured() || !supabase) {
    throw new Error('Studio media service requires an active Supabase configuration.')
  }
}

function extractEdgeError(error, data, fallback) {
  if (data && typeof data === 'object' && typeof data.error === 'string' && data.error.trim()) {
    return data.error.trim()
  }
  if (error && typeof error.message === 'string' && error.message.trim()) {
    return error.message.trim()
  }
  return fallback
}

async function invokeEdgeFunction(name, body) {
  assertConfigured()
  const { data, error } = await supabase.functions.invoke(name, { body })

  if (error) {
    // Attempt to read structured JSON error body if FunctionsHttpError carries response context
    let serverMsg = ''
    if (error.context && typeof error.context.json === 'function') {
      try {
        const parsed = await error.context.json()
        if (parsed && typeof parsed.error === 'string') {
          serverMsg = parsed.error
        }
      } catch {
        // Ignore parse failures and use fallback
      }
    }
    throw new Error(serverMsg || extractEdgeError(error, data, 'Media operation failed.'))
  }

  if (data && typeof data === 'object' && data.error) {
    throw new Error(String(data.error))
  }

  return data
}

export function inferMediaTypeFromFile(file, fallbackType = 'Image') {
  const mime = cleanString(file?.type).toLowerCase()
  const ext = getExtension(file?.name)
  if (ACCEPTED_VIDEO_MIME_TYPES.has(mime) || VIDEO_EXTENSIONS.has(ext)) {
    return 'Video'
  }
  return MEDIA_TYPES.includes(fallbackType) && fallbackType !== 'Video' ? fallbackType : 'Image'
}

export function validateMediaFileSelection(file, mediaType) {
  if (!file) {
    return { valid: false, error: 'Select a valid file to upload.' }
  }

  const category = MEDIA_TYPES.includes(mediaType) ? mediaType : 'Image'
  const isVideo = category === 'Video'
  const mime = cleanString(file.type).toLowerCase()
  const ext = getExtension(file.name)
  const size = Number(file.size)

  if (!Number.isFinite(size) || size <= 0) {
    return { valid: false, error: 'The selected file is empty.' }
  }

  if (isVideo) {
    const validType = ACCEPTED_VIDEO_MIME_TYPES.has(mime) || VIDEO_EXTENSIONS.has(ext)
    if (!validType || (mime && !ACCEPTED_VIDEO_MIME_TYPES.has(mime))) {
      return {
        valid: false,
        error: 'Unsupported video format. Upload MP4, WebM, or MOV walkthrough files.',
      }
    }
    if (size > MAX_VIDEO_BYTES) {
      return {
        valid: false,
        error: `Video exceeds the 100 MB limit (${(size / (1024 * 1024)).toFixed(1)} MB selected).`,
      }
    }
    return { valid: true, resourceType: 'video' }
  }

  const validImage = ACCEPTED_IMAGE_MIME_TYPES.has(mime) || IMAGE_EXTENSIONS.has(ext)
  if (!validImage || (mime && !ACCEPTED_IMAGE_MIME_TYPES.has(mime))) {
    return {
      valid: false,
      error: 'Unsupported image format. Upload JPG, PNG, WebP, or AVIF architectural plates.',
    }
  }
  if (size > MAX_IMAGE_BYTES) {
    return {
      valid: false,
      error: `File exceeds the 10 MB limit (${(size / (1024 * 1024)).toFixed(1)} MB selected).`,
    }
  }

  return { valid: true, resourceType: 'image' }
}

export async function requestSignedUpload(projectId, file, mediaType) {
  const cleanId = cleanString(projectId)
  if (!ADMIN_PROJECT_UUID_REGEX.test(cleanId)) {
    throw new Error('Valid project UUID is required.')
  }

  return invokeEdgeFunction('cloudinary-sign-upload', {
    projectId: cleanId,
    mediaType,
    fileName: file.name || 'asset',
    mimeType: cleanString(file.type).toLowerCase(),
    fileSizeBytes: Number(file.size),
  })
}

export function uploadFileWithSignedParams({
  file,
  signedPayload,
  onProgress,
  onXhrReady,
}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    if (typeof onXhrReady === 'function') {
      onXhrReady(xhr)
    }

    xhr.open('POST', signedPayload.uploadUrl, true)

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && typeof onProgress === 'function') {
        const pct = Math.min(100, Math.max(0, Math.round((event.loaded / event.total) * 100)))
        onProgress(pct)
      }
    }

    xhr.onload = () => {
      let parsed = {}
      try {
        parsed = JSON.parse(xhr.responseText || '{}')
      } catch {
        // Fallback handled cleanly below
      }

      if (xhr.status >= 200 && xhr.status < 300 && parsed.public_id) {
        if (typeof onProgress === 'function') onProgress(100)
        resolve(parsed)
      } else {
        const cldMsg = parsed?.error?.message || `Cloudinary rejected upload (HTTP ${xhr.status}).`
        reject(new Error(cldMsg))
      }
    }

    xhr.onerror = () => {
      reject(new Error('Network interruption while uploading media to Cloudinary.'))
    }

    xhr.onabort = () => {
      const abortErr = new Error('Upload cancelled.')
      abortErr.name = 'AbortError'
      reject(abortErr)
    }

    const form = new FormData()
    form.append('file', file)
    form.append('api_key', signedPayload.apiKey)
    form.append('timestamp', String(signedPayload.timestamp))
    form.append('signature', signedPayload.signature)
    form.append('public_id', signedPayload.publicId)
    form.append('type', signedPayload.deliveryType)
    form.append('allowed_formats', signedPayload.allowedFormats)
    if (signedPayload.overwrite !== undefined) {
      form.append('overwrite', String(signedPayload.overwrite))
    }

    xhr.send(form)
  })
}

export async function verifyAndSaveUploadedAsset({
  projectId,
  publicId,
  draftPublicId = '',
  version,
  cloudinarySignature,
  mediaType,
  alt = '',
  caption = '',
  makeCover = false,
  replaceMediaId = '',
}) {
  return invokeEdgeFunction('cloudinary-verify-asset', {
    action: 'verify_and_save',
    projectId,
    publicId,
    draftPublicId: cleanString(draftPublicId) || undefined,
    version,
    cloudinarySignature,
    mediaType,
    alt,
    caption,
    makeCover: Boolean(makeCover),
    replaceMediaId: cleanString(replaceMediaId) || undefined,
  })
}

export async function fetchSignedProjectDeliveryUrls(projectId) {
  const cleanId = cleanString(projectId)
  if (!ADMIN_PROJECT_UUID_REGEX.test(cleanId)) return { mediaUrls: {}, coverUrls: null }
  return invokeEdgeFunction('cloudinary-delivery-url', { projectId: cleanId })
}

export async function fetchSignedCoverThumbnails(projectIds = []) {
  const cleanIds = projectIds
    .map((id) => cleanString(id))
    .filter((id) => ADMIN_PROJECT_UUID_REGEX.test(id))
  if (cleanIds.length === 0) return {}

  const res = await invokeEdgeFunction('cloudinary-delivery-url', {
    coverProjectIds: cleanIds,
  })
  return res?.coverUrls || {}
}

export async function setProjectCoverMedia(projectId, mediaId = null) {
  assertConfigured()
  const cleanId = cleanString(projectId)
  const cleanMediaId = mediaId ? cleanString(mediaId) : null

  const { data, error } = await supabase.rpc('set_project_cover_media', {
    p_project_id: cleanId,
    p_media_id: cleanMediaId,
  })

  if (error) {
    throw new Error(error.message || 'Unable to update project cover image.')
  }
  return data
}

export async function reorderProjectMedia(projectId, orderedMediaIds) {
  assertConfigured()
  const cleanId = cleanString(projectId)
  const { data, error } = await supabase.rpc('reorder_project_media', {
    p_project_id: cleanId,
    p_media_ids: orderedMediaIds,
  })

  if (error) {
    throw new Error(error.message || 'Unable to reorder gallery media.')
  }
  return data
}

export async function updateProjectMediaMetadata(
  projectId,
  mediaId,
  { type, alt, caption, syncCover = false }
) {
  assertConfigured()
  const cleanProjectId = cleanString(projectId)
  const cleanMediaId = cleanString(mediaId)

  const payload = {
    alt: cleanString(alt).slice(0, 300),
    caption: cleanString(caption).slice(0, 500),
  }
  if (MEDIA_TYPES.includes(type) && type !== 'Video') {
    payload.type = type
  }

  const { data, error } = await supabase
    .from('project_media')
    .update(payload)
    .eq('id', cleanMediaId)
    .eq('project_id', cleanProjectId)
    .select('*')
    .maybeSingle()

  if (error || !data) {
    throw new Error(error?.message || 'Unable to save media metadata.')
  }

  if (syncCover && data.type !== 'Video') {
    await setProjectCoverMedia(cleanProjectId, cleanMediaId).catch(() => {})
  }

  return data
}

export async function syncProjectPublicationStatus(projectId, targetStatus, { operationId = '' } = {}) {
  assertConfigured()
  const cleanId = cleanString(projectId)
  const cleanTarget = targetStatus === 'Published' ? 'Published' : 'Draft'
  const opId = cleanString(operationId) || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : '')

  const { data, error } = await supabase.functions.invoke('cloudinary-verify-asset', {
    body: {
      action: 'sync_visibility',
      projectId: cleanId,
      targetStatus: cleanTarget,
      operationId: opId || undefined,
    },
  })

  if (error) {
    let httpStatus = Number(error?.context?.status) || 0
    let serverBody = data && typeof data === 'object' ? data : {}
    if (error.context && typeof error.context.json === 'function') {
      try {
        const parsed = await error.context.json()
        if (parsed && typeof parsed === 'object') {
          serverBody = parsed
        }
      } catch {
        // Ignore parse failures
      }
    }
    const isTimeout =
      error.name === 'AbortError' ||
      /timeout|timed out|abort/i.test(String(error.message || '')) ||
      httpStatus === 504
    return normalizeVisibilitySyncResponse({
      httpStatus: httpStatus || 502,
      httpOk: false,
      data: serverBody,
      targetStatus: cleanTarget,
      timedOut: isTimeout,
      transportError: serverBody?.error || error.message || '',
    })
  }

  return normalizeVisibilitySyncResponse({
    httpStatus: 200,
    httpOk: true,
    data: data || {},
    targetStatus: cleanTarget,
  })
}

export async function checkProjectCdnLockdown(projectId, urls = []) {
  const cleanId = cleanString(projectId)
  return invokeEdgeFunction('cloudinary-verify-asset', {
    action: 'check_cdn_lockdown',
    projectId: cleanId,
    urls,
  })
}

export async function reconcileProjectMedia(projectId, { cleanupOrphans = true } = {}) {
  const cleanId = cleanString(projectId)
  return invokeEdgeFunction('cloudinary-verify-asset', {
    action: 'reconcile_project',
    projectId: cleanId,
    cleanupOrphans: Boolean(cleanupOrphans),
  })
}

export async function deleteProjectMediaItem(projectId, mediaId) {
  return invokeEdgeFunction('cloudinary-delete-asset', {
    action: 'delete_media',
    projectId: cleanString(projectId),
    mediaId: cleanString(mediaId),
  })
}

export async function deleteDraftProjectWithAssets(projectId) {
  return invokeEdgeFunction('cloudinary-delete-asset', {
    action: 'delete_project',
    projectId: cleanString(projectId),
  })
}
