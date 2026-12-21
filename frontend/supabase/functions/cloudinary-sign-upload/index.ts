import {
  ALLOWED_IMAGE_FORMATS,
  ALLOWED_MEDIA_TYPES,
  ALLOWED_VIDEO_FORMATS,
  IMAGE_MIME_FORMATS,
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  UUID_REGEX,
  VIDEO_MIME_FORMATS,
  checkMutationMaintenanceGate,
  getCloudinaryEnv,
  handleCors,
  jsonResponse,
  requireActiveAdmin,
  sanitizeDbError,
  signCloudinaryParams,
} from '../_shared/cloudinary.ts'

function extractSafeExtension(fileName: string): string {
  const parts = fileName.trim().toLowerCase().split('.')
  if (parts.length < 2) return ''
  return parts[parts.length - 1].replace(/[^a-z0-9]/g, '')
}

Deno.serve(async (req: Request) => {
  const cors = handleCors(req)
  if (cors) return cors

  const { auth, errorResponse } = await requireActiveAdmin(req)
  if (errorResponse || !auth) return errorResponse!

  const maint = checkMutationMaintenanceGate()
  if (maint) return maint

  if (!auth.serviceClient) {
    return jsonResponse(
      { error: 'Trusted backend service client is required for upload authorization.' },
      500
    )
  }

  let env
  try {
    env = getCloudinaryEnv()
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : 'Cloudinary server config missing.' },
      500
    )
  }

  let body: Record<string, unknown> = {}
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return jsonResponse({ error: 'Invalid JSON request payload.' }, 400)
  }

  const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : ''
  const mediaType = typeof body.mediaType === 'string' ? body.mediaType.trim() : 'Image'
  const fileName = typeof body.fileName === 'string' ? body.fileName.trim() : ''
  const mimeType = typeof body.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : ''
  const fileSizeBytes = Number(body.fileSizeBytes)

  if (!UUID_REGEX.test(projectId)) {
    return jsonResponse({ error: 'Valid project UUID is required.' }, 400)
  }

  if (!ALLOWED_MEDIA_TYPES.has(mediaType)) {
    return jsonResponse({ error: 'Unsupported architectural media category.' }, 400)
  }

  if (!Number.isFinite(fileSizeBytes) || fileSizeBytes <= 0) {
    return jsonResponse({ error: 'Valid positive file size is required.' }, 400)
  }

  const isVideo = mediaType === 'Video'
  const resourceType: 'image' | 'video' = isVideo ? 'video' : 'image'
  const ext = extractSafeExtension(fileName)

  if (isVideo) {
    const mimeOk = Boolean(VIDEO_MIME_FORMATS[mimeType])
    const extOk = ext ? ALLOWED_VIDEO_FORMATS.has(ext) : false
    if (!mimeOk && !extOk) {
      return jsonResponse(
        { error: 'Unsupported video format. Allowed formats: MP4, WebM, MOV.' },
        400
      )
    }
    if (mimeType && !VIDEO_MIME_FORMATS[mimeType]) {
      return jsonResponse(
        { error: 'Unsupported video MIME type. Allowed formats: MP4, WebM, MOV.' },
        400
      )
    }
    if (fileSizeBytes > MAX_VIDEO_BYTES) {
      return jsonResponse(
        { error: 'Video exceeds the 100 MB studio upload limit.' },
        400
      )
    }
  } else {
    const mimeOk = Boolean(IMAGE_MIME_FORMATS[mimeType])
    const extOk = ext ? ALLOWED_IMAGE_FORMATS.has(ext) : false
    if (!mimeOk && !extOk) {
      return jsonResponse(
        { error: 'Unsupported image format. Allowed formats: JPG, PNG, WebP, AVIF.' },
        400
      )
    }
    if (mimeType && !IMAGE_MIME_FORMATS[mimeType]) {
      return jsonResponse(
        { error: 'Unsupported image MIME type. Allowed formats: JPG, PNG, WebP, AVIF.' },
        400
      )
    }
    if (fileSizeBytes > MAX_IMAGE_BYTES) {
      return jsonResponse(
        { error: 'Image exceeds the 10 MB Cloudinary Free-plan upload limit.' },
        400
      )
    }
  }

  const { data: projectRow, error: projectErr } = await auth.userClient
    .from('projects')
    .select(
      'id, publication_status, publication_generation, active_publication_op_id, active_publication_state, active_publication_expires_at'
    )
    .eq('id', projectId)
    .maybeSingle()

  if (projectErr) {
    return jsonResponse(
      sanitizeDbError(projectErr, 'Unable to verify target project record.'),
      502
    )
  }

  if (!projectRow) {
    return jsonResponse({ error: 'Target project record was not found.' }, 404)
  }

  const activeLockUnexpired =
    Boolean(projectRow.active_publication_op_id) &&
    Boolean(projectRow.active_publication_expires_at) &&
    new Date(projectRow.active_publication_expires_at).getTime() > Date.now()

  if (
    projectRow.active_publication_state === 'deleting' ||
    projectRow.active_publication_state === 'deletion_failed' ||
    projectRow.active_publication_state === 'recovery_required'
  ) {
    return jsonResponse(
      {
        ok: false,
        conflict: true,
        error:
          'Project deletion or recovery lock is active. New upload signatures are blocked until resolution.',
      },
      409
    )
  }

  if (activeLockUnexpired) {
    return jsonResponse(
      {
        ok: false,
        conflict: true,
        error: 'A visibility transition lock is currently active for this project. Wait before uploading.',
      },
      409
    )
  }

  const deliveryType: 'authenticated' | 'upload' =
    projectRow.publication_status === 'Published' ? 'upload' : 'authenticated'

  const allowedFormats = isVideo ? 'mp4,webm,mov' : 'jpg,jpeg,png,webp,avif'
  const assetKey = crypto.randomUUID()
  const pidLower = projectId.toLowerCase()
  const draftPublicId = `ksa/projects/${pidLower}/draft/${assetKey}`
  const genNum = Number(projectRow.publication_generation) > 0 ? Math.round(Number(projectRow.publication_generation)) : 1
  const genShort = crypto.randomUUID().replace(/-/g, '').slice(0, 8)
  const publicId =
    deliveryType === 'upload'
      ? `ksa/projects/${pidLower}/pub/g${genNum}-${genShort}/${assetKey}`
      : draftPublicId
  const timestamp = Math.floor(Date.now() / 1000)

  const { data: reserveData, error: reserveErr } = await auth.serviceClient.rpc(
    'reserve_project_upload_authorization',
    {
      p_project_id: projectId,
      p_public_id: publicId,
      p_draft_public_id: draftPublicId,
      p_resource_type: resourceType,
      p_delivery_type: deliveryType,
      p_signature_timestamp: timestamp,
      p_admin_user_id: auth.user.id,
    }
  )

  // Fail CLOSED if Migration 006 upload reservation RPC is missing
  if (reserveErr) {
    if (reserveErr.code === '42883' || reserveErr.code === 'PGRST202') {
      return jsonResponse(
        {
          error:
            'Database migration 006_lease_clock_and_deletion_authority.sql must be applied before issuing upload signatures.',
        },
        503
      )
    }
    const status =
      reserveErr.code === 'P0002' ? 404 : reserveErr.code === '40001' ? 409 : 502
    return jsonResponse(
      sanitizeDbError(
        reserveErr,
        status === 409
          ? 'Project deletion authority or publication transition is active. Upload signature rejected.'
          : status === 404
            ? 'Target project record was deleted or could not be found.'
            : 'Unable to reserve upload signature authorization.'
      ),
      status
    )
  }

  if (reserveData?.reserved !== true ||
      !UUID_REGEX.test(String(reserveData?.authorizationId || '')) ||
      reserveData?.projectId !== pidLower ||
      reserveData?.publicId !== publicId ||
      reserveData?.publicationStatus !== projectRow.publication_status ||
      reserveData?.publicationGeneration !== Number(projectRow.publication_generation) ||
      typeof reserveData?.signatureExpiresAt !== 'string' ||
      !Number.isFinite(Date.parse(reserveData.signatureExpiresAt)) ||
      Date.parse(reserveData.signatureExpiresAt) <= Date.now()) {
    return jsonResponse({ error: 'Upload reservation confirmation failed.' }, 409)
  }

  const signedParams: Record<string, string | number> = {
    allowed_formats: allowedFormats,
    overwrite: 'false',
    public_id: publicId,
    timestamp,
    type: deliveryType,
  }

  const signature = await signCloudinaryParams(signedParams, env.apiSecret)

  return jsonResponse({
    uploadUrl: `https://api.cloudinary.com/v1_1/${env.cloudName}/${resourceType}/upload`,
    cloudName: env.cloudName,
    apiKey: env.apiKey,
    signature,
    timestamp,
    signatureExpiresAt:
      (reserveData && typeof reserveData === 'object'
        ? (reserveData as Record<string, unknown>).signatureExpiresAt
        : null) || new Date((timestamp + 3600) * 1000).toISOString(),
    publicId,
    draftPublicId,
    resourceType,
    deliveryType,
    allowedFormats,
    overwrite: 'false',
    maxFileSizeBytes: isVideo ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES,
  })
})
