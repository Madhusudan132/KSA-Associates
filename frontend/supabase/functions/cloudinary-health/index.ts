import {
  buildSignedCloudinaryDeliveryUrl,
  cloudinaryAdminRequest,
  cloudinarySignedUploadCall,
  getCloudinaryEnv,
  handleCors,
  jsonResponse,
  requireActiveAdmin,
  signCloudinaryParams,
  type CloudinaryEnv,
} from '../_shared/cloudinary.ts'

// Tiny valid 1x1 transparent PNG (68 bytes) for temporary capability probing
const PROBE_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

function sanitizeCloudinaryError(
  env: CloudinaryEnv,
  res: Response,
  data: Record<string, unknown>
): Record<string, unknown> {
  const errObj =
    data.error && typeof data.error === 'object'
      ? (data.error as Record<string, unknown>)
      : null
  const rawMsg =
    typeof errObj?.message === 'string'
      ? errObj.message
      : typeof data.message === 'string'
        ? data.message
        : ''
  const rawHeader = res.headers.get('x-cld-error') || ''

  const scrub = (text: string) =>
    text
      .replaceAll(env.apiKey, '<API_KEY>')
      .replaceAll(env.apiSecret, '<API_SECRET>')
      .replace(/\b[0-9a-f]{40,64}\b/gi, '<HEX_REDACTED>')
      .slice(0, 400)

  return {
    httpStatus: res.status,
    xCldError: rawHeader ? scrub(rawHeader) : null,
    errorMessage: rawMsg ? scrub(rawMsg) : null,
  }
}

async function runUploadTypeProbe(
  env: CloudinaryEnv,
  deliveryType: 'authenticated' | 'private' | 'upload'
): Promise<Record<string, unknown>> {
  const probePublicId = `ksa/probes/cap-probe-${deliveryType}-${crypto.randomUUID()}`
  const timestamp = Math.floor(Date.now() / 1000)

  const signFields: Record<string, string | number> = {
    public_id: probePublicId,
    timestamp,
    type: deliveryType,
  }
  const signature = await signCloudinaryParams(signFields, env.apiSecret)

  const form = new FormData()
  form.append('file', PROBE_PNG_DATA_URI)
  form.append('api_key', env.apiKey)
  form.append('timestamp', String(timestamp))
  form.append('signature', signature)
  form.append('public_id', probePublicId)
  form.append('type', deliveryType)

  const uploadRes = await fetch(
    `https://api.cloudinary.com/v1_1/${env.cloudName}/image/upload`,
    { method: 'POST', body: form }
  )
  const uploadData = (await uploadRes.json().catch(() => ({}))) as Record<string, unknown>

  const report: Record<string, unknown> = {
    requestedType: deliveryType,
    uploadOk: uploadRes.ok,
    uploadStatus: uploadRes.status,
    actualType: uploadData.type ?? null,
    version: uploadData.version ?? null,
  }

  if (!uploadRes.ok) {
    report.sanitizedError = sanitizeCloudinaryError(env, uploadRes, uploadData)
    return report
  }

  let currentDeliveryType: 'authenticated' | 'private' | 'upload' = deliveryType
  try {
    const rawUrl = typeof uploadData.secure_url === 'string' ? uploadData.secure_url : ''
    const version = uploadData.version ? String(uploadData.version) : ''

    const unsignedUrl = rawUrl
      ? rawUrl.replace(/\/s--[^/]+--\//, '/')
      : `https://res.cloudinary.com/${env.cloudName}/image/${deliveryType}/${version ? `v${version}/` : ''}${probePublicId}.png`

    const signedUrl = await buildSignedCloudinaryDeliveryUrl(env, {
      publicId: probePublicId,
      resourceType: 'image',
      deliveryType,
      format: 'png',
      version,
    })

    const [unsignedFetch, signedFetch] = await Promise.all([
      fetch(unsignedUrl),
      fetch(signedUrl),
    ])

    report.unsignedStatus = unsignedFetch.status
    report.unsignedBlocked = !unsignedFetch.ok
    report.signedStatus = signedFetch.status
    report.signedAllowed = signedFetch.ok

    if (deliveryType === 'authenticated' || deliveryType === 'private') {
      const promoteRes = await cloudinarySignedUploadCall(env, 'image', 'rename', {
        from_public_id: probePublicId,
        to_public_id: probePublicId,
        type: deliveryType,
        to_type: 'upload',
        overwrite: true,
        invalidate: true,
      })
      report.promoteToUploadOk = promoteRes.ok
      report.promoteToUploadStatus = promoteRes.status
      if (promoteRes.ok) {
        currentDeliveryType = 'upload'
        const demoteRes = await cloudinarySignedUploadCall(env, 'image', 'rename', {
          from_public_id: probePublicId,
          to_public_id: probePublicId,
          type: 'upload',
          to_type: deliveryType,
          overwrite: true,
          invalidate: true,
        })
        report.demoteBackOk = demoteRes.ok
        report.demoteBackStatus = demoteRes.status
        if (demoteRes.ok) {
          currentDeliveryType = deliveryType
        }
      }
    }
  } finally {
    const destroyRes = await cloudinarySignedUploadCall(env, 'image', 'destroy', {
      public_id: probePublicId,
      type: currentDeliveryType,
      invalidate: true,
    })
    report.cleanupOk = destroyRes.ok
  }

  return report
}

Deno.serve(async (req: Request) => {
  const cors = handleCors(req)
  if (cors) return cors

  const { auth, errorResponse } = await requireActiveAdmin(req)
  if (errorResponse || !auth) return errorResponse!

  let env: CloudinaryEnv
  try {
    env = getCloudinaryEnv()
  } catch (err) {
    return jsonResponse(
      { ok: false, error: err instanceof Error ? err.message : 'Cloudinary config missing.' },
      500
    )
  }

  let body: Record<string, unknown> = {}
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    body = {}
  }

  const probeDraftProtection = body.probeDraftProtection === true

  try {
    const [pingRes, usageRes, authImgList, authVidList, privImgList] = await Promise.all([
      cloudinaryAdminRequest(env, '/ping'),
      cloudinaryAdminRequest(env, '/usage'),
      cloudinaryAdminRequest(env, '/resources/image/authenticated?max_results=1'),
      cloudinaryAdminRequest(env, '/resources/video/authenticated?max_results=1'),
      cloudinaryAdminRequest(env, '/resources/image/private?max_results=1'),
    ])

    const result: Record<string, unknown> = {
      ok: pingRes.ok,
      cloudName: env.cloudName,
      adminVerified: true,
      adminRole: auth.adminRole,
      pingStatus: pingRes.status,
      pingBody: pingRes.data,
      planSummary: usageRes.ok
        ? {
            plan: usageRes.data.plan ?? null,
            lastUpdated: usageRes.data.last_updated ?? null,
          }
        : { status: usageRes.status },
      listingCapabilities: {
        authenticatedImage: { ok: authImgList.ok, status: authImgList.status },
        authenticatedVideo: { ok: authVidList.ok, status: authVidList.status },
        privateImage: { ok: privImgList.ok, status: privImgList.status },
      },
    }

    if (probeDraftProtection) {
      const authenticatedProbe = await runUploadTypeProbe(env, 'authenticated')
      const privateProbe = authenticatedProbe.uploadOk
        ? null
        : await runUploadTypeProbe(env, 'private')
      const uploadProbe = await runUploadTypeProbe(env, 'upload')

      // Keep top-level `draftProtectionProbe` for dashboard UI compatibility
      result.draftProtectionProbe = authenticatedProbe
      result.uploadTypeProbes = {
        authenticated: authenticatedProbe,
        private: privateProbe,
        upload: uploadProbe,
      }
    }

    return jsonResponse(result, pingRes.ok ? 200 : 502)
  } catch (err) {
    return jsonResponse(
      { ok: false, error: err instanceof Error ? err.message : 'Cloudinary probe failed.' },
      500
    )
  }
})
