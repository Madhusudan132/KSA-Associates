import {
  ALLOWED_IMAGE_FORMATS,
  ALLOWED_VIDEO_FORMATS,
  ALLOWED_MEDIA_TYPES,
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  UUID_REGEX,
  assertOperationLeaseWithMargin,
  buildCanonicalMediaUrls,
  checkMutationMaintenanceGate,
  cloudinaryAdminRequest,
  cloudinarySignedUploadCall,
  deriveDraftPublicId,
  derivePublishedPublicId,
  getCloudinaryEnv,
  handleCors,
  isOwnedProjectPublicId,
  jsonResponse,
  mergeRetiredPublicIds,
  requireActiveAdmin,
  sanitizeDbError,
  sweepAndVerifyProjectBuckets,
  verifyCloudinaryResponseSignature,
  verifyTombstoneCronRequest,
  type CloudinaryEnv,
} from '../_shared/cloudinary.ts'

async function resolveCloudinaryResourceCandidates(
  env: CloudinaryEnv,
  resourceType: 'image' | 'video',
  candidates: Array<{ publicId: string; deliveryType: 'authenticated' | 'upload' }>
) {
  const seen = new Set<string>()
  for (const item of candidates) {
    const pid = typeof item.publicId === 'string' ? item.publicId.trim() : ''
    if (!pid) continue
    const key = `${item.deliveryType}:${pid}`
    if (seen.has(key)) continue
    seen.add(key)

    const res = await cloudinaryAdminRequest(
      env,
      `/resources/${resourceType}/${item.deliveryType}/${encodeURIComponent(pid)}`
    )
    if (res.ok && res.data) {
      return {
        found: true,
        publicId: pid,
        deliveryType: item.deliveryType,
        data: res.data,
      }
    }
  }
  return { found: false, publicId: '', deliveryType: null, data: null }
}

function buildPublicUrlsToCheckForRow(
  row: Record<string, unknown>,
  urls: { url: string; posterUrl: string },
  resourceType: 'image' | 'video'
) {
  const list: Array<{ url: string; label: string; publicId: string; resourceType: 'image' | 'video' }> = []
  const rowType = String(row.type || 'Image')
  const publicId = String(row.cloudinary_public_id || '')

  if (urls.url) {
    list.push({
      url: urls.url,
      label: `${rowType} original`,
      publicId,
      resourceType,
    })
  }
  if (resourceType === 'video' && urls.posterUrl) {
    list.push({
      url: urls.posterUrl,
      label: 'Video poster',
      publicId,
      resourceType,
    })
  } else if (resourceType === 'image' && urls.url.includes('/upload/')) {
    const isTech = rowType === 'Architectural Drawing' || rowType === 'Floor Plan'
    const xf = isTech ? 'f_auto,q_90,w_1600,c_limit' : 'f_auto,q_auto,w_960,c_limit'
    list.push({
      url: urls.url.replace('/upload/', `/upload/${xf}/`),
      label: `${rowType} transformed`,
      publicId,
      resourceType,
    })
  }
  return list
}

function buildRetiredPublicUrlsForRow(row: Record<string, unknown>) {
  const urls: string[] = []
  const rowType = String(row.type || 'Image')
  const rawUrl = typeof row.url === 'string' ? row.url.trim() : ''
  const rawPoster = typeof row.poster_url === 'string' ? row.poster_url.trim() : ''

  if (rawUrl && rawUrl.includes('/upload/')) {
    urls.push(rawUrl)
    if (row.cloudinary_resource_type !== 'video' && rowType !== 'Video') {
      const isTech = rowType === 'Architectural Drawing' || rowType === 'Floor Plan'
      const xf = isTech ? 'f_auto,q_90,w_1600,c_limit' : 'f_auto,q_auto,w_960,c_limit'
      urls.push(rawUrl.replace('/upload/', `/upload/${xf}/`))
    }
  }
  if (rawPoster && rawPoster.includes('/upload/')) {
    urls.push(rawPoster)
  }
  return urls
}


async function assertOperationLeaseHeld(
  userClient: NonNullable<Awaited<ReturnType<typeof requireActiveAdmin>>['auth']>['userClient'],
  serviceClient: NonNullable<NonNullable<Awaited<ReturnType<typeof requireActiveAdmin>>['auth']>['serviceClient']>,
  adminUserId: string,
  projectId: string,
  operationId: string
): Promise<{ held: boolean; error: string }> {
  const res = await assertOperationLeaseWithMargin(
    userClient,
    projectId,
    operationId
  )

  if (!res.held) {
    return { held: false, error: res.error }
  }

  try {
    const { data, error } = await serviceClient.rpc(
      'authorize_project_publication_mutation',
      {
        p_project_id: projectId,
        p_operation_id: operationId,
        p_admin_user_id: adminUserId,
      }
    )

    if (
      error ||
      data?.authorized !== true ||
      data?.projectId !== projectId ||
      data?.operationId !== operationId ||
      typeof data?.mutationAuthorizedAt !== 'string' ||
      !Number.isFinite(Date.parse(data.mutationAuthorizedAt)) ||
      typeof data?.remainingSeconds !== 'number' ||
      !Number.isFinite(data.remainingSeconds) ||
      data.remainingSeconds <= 20
    ) {
      return {
        held: false,
        error: 'Trusted publication mutation authorization failed.',
      }
    }

    return { held: true, error: '' }
  } catch {
    return {
      held: false,
      error: 'Publication mutation authorization unavailable.',
    }
  }
}


async function compensateGenerationToAuthenticated(
  env: CloudinaryEnv,
  userClient: NonNullable<Awaited<ReturnType<typeof requireActiveAdmin>>['auth']>['userClient'],
  serviceClient: NonNullable<NonNullable<Awaited<ReturnType<typeof requireActiveAdmin>>['auth']>['serviceClient']>,
  adminUserId: string,
  projectId: string,
  operationId: string,
  mediaRows: Array<Record<string, unknown>>,
  promotedTargetsByMediaId: Map<string, string>,
  currentGeneration: number,
  originalCoverImage: Record<string, unknown>
) {
  const mediaUpdates: Array<Record<string, unknown>> = []
  const failedCompensations: Array<{ mediaId: string; publicId: string; error: string }> = []
  const updatedById = new Map<string, Record<string, unknown>>()
  let fencedDuringCompensation = false

  for (const row of mediaRows) {
    const mediaId = String(row.id || '')
    const curPid = typeof row.cloudinary_public_id === 'string' ? row.cloudinary_public_id : ''
    if (!mediaId || !curPid) continue

    const resourceType: 'image' | 'video' =
      row.cloudinary_resource_type === 'video' || row.type === 'Video' ? 'video' : 'image'
    const draftPublicId = deriveDraftPublicId(
      projectId,
      curPid,
      typeof row.draft_cloudinary_public_id === 'string' ? row.draft_cloudinary_public_id : null,
      mediaId
    )
    const attemptedPublicId = promotedTargetsByMediaId.get(mediaId) || ''

    const located = await resolveCloudinaryResourceCandidates(env, resourceType, [
      { publicId: attemptedPublicId, deliveryType: 'upload' },
      { publicId: curPid, deliveryType: 'upload' },
      { publicId: draftPublicId, deliveryType: 'authenticated' },
      { publicId: curPid, deliveryType: 'authenticated' },
      { publicId: draftPublicId, deliveryType: 'upload' },
    ])

    if (!located.found || !located.data) {
      failedCompensations.push({
        mediaId,
        publicId: curPid,
        error: 'Asset could not be located on Cloudinary during Draft compensation.',
      })
      continue
    }

    if (located.publicId !== draftPublicId || located.deliveryType !== 'authenticated') {
const lease = await assertOperationLeaseHeld(
  userClient,
  serviceClient,
  adminUserId,
  projectId,
  operationId
)
      if (!lease.held) {
        fencedDuringCompensation = true
        failedCompensations.push({
          mediaId,
          publicId: located.publicId,
          error: lease.error,
        })
        break
      }
      await cloudinarySignedUploadCall(env, resourceType, 'rename', {
        from_public_id: located.publicId,
        to_public_id: draftPublicId,
        type: located.deliveryType!,
        to_type: 'authenticated',
        overwrite: true,
        invalidate: true,
      })
    }

    const [verifyAuth, verifyPubOld, verifyPubCur] = await Promise.all([
      cloudinaryAdminRequest(
        env,
        `/resources/${resourceType}/authenticated/${encodeURIComponent(draftPublicId)}`
      ),
      attemptedPublicId
        ? cloudinaryAdminRequest(
            env,
            `/resources/${resourceType}/upload/${encodeURIComponent(attemptedPublicId)}`
          )
        : Promise.resolve({ ok: false, status: 404, data: {} }),
      curPid !== attemptedPublicId && curPid.includes('/pub/')
        ? cloudinaryAdminRequest(
            env,
            `/resources/${resourceType}/upload/${encodeURIComponent(curPid)}`
          )
        : Promise.resolve({ ok: false, status: 404, data: {} }),
    ])

    if (!verifyAuth.ok || verifyPubOld.status !== 404 || verifyPubCur.status !== 404) {
      failedCompensations.push({
        mediaId,
        publicId: draftPublicId,
        error: `Compensation verification failed (auth=${verifyAuth.status}, attemptedPub=${verifyPubOld.status}, curPub=${verifyPubCur.status}).`,
      })
      continue
    }

    const resolvedVersion =
      Number(verifyAuth.data.version) > 0
        ? Math.round(Number(verifyAuth.data.version))
        : Number(row.cloudinary_version) > 0
          ? Number(row.cloudinary_version)
          : 1
    const resolvedFormat =
      typeof verifyAuth.data.format === 'string' && verifyAuth.data.format
        ? verifyAuth.data.format.toLowerCase()
        : String(row.cloudinary_format || '')
    const verifiedAssetId =
      typeof verifyAuth.data.asset_id === 'string' && verifyAuth.data.asset_id.trim()
        ? verifyAuth.data.asset_id.trim()
        : (typeof row.cloudinary_asset_id === 'string' ? row.cloudinary_asset_id : null)

    const authUrls = buildCanonicalMediaUrls(env.cloudName, {
      publicId: draftPublicId,
      resourceType,
      deliveryType: 'authenticated',
      format: resolvedFormat,
      version: resolvedVersion,
    })

    const nextRetired = mergeRetiredPublicIds(
      row.retired_public_ids,
      attemptedPublicId || null,
      curPid.includes('/pub/') ? curPid : null
    )

    const updateObj = {
      id: mediaId,
      url: authUrls.url,
      thumbnail_url: authUrls.thumbnailUrl,
      poster_url: authUrls.posterUrl,
      cloudinary_asset_id: verifiedAssetId,
      cloudinary_public_id: draftPublicId,
      draft_cloudinary_public_id: draftPublicId,
      cloudinary_delivery_type: 'authenticated',
      cloudinary_version: resolvedVersion,
      cloudinary_format: resolvedFormat,
      publication_generation: currentGeneration,
      retired_public_ids: nextRetired,
    }
    mediaUpdates.push(updateObj)
    updatedById.set(mediaId, { ...row, ...updateObj })
  }

  let revertedCover = { ...originalCoverImage }
  const srcMediaId =
    typeof originalCoverImage.source_media_id === 'string' ? originalCoverImage.source_media_id : ''
  if (srcMediaId && updatedById.has(srcMediaId)) {
    const m = updatedById.get(srcMediaId)!
    revertedCover = {
      ...originalCoverImage,
      url: m.url,
      thumbnail_url: m.thumbnail_url || m.url,
      cloudinary_asset_id: m.cloudinary_asset_id,
      cloudinary_public_id: m.cloudinary_public_id,
      cloudinary_delivery_type: 'authenticated',
      cloudinary_version: m.cloudinary_version,
      cloudinary_format: m.cloudinary_format,
      publication_generation: currentGeneration,
    }
  }

  const assetsLockedToDraft = failedCompensations.length === 0 && !fencedDuringCompensation
  return {
    fencedDuringCompensation,
    assetsLockedToDraft,
    failedCompensations,
    mediaUpdates,
    coverImage: revertedCover,
    mediaVisibilityState: assetsLockedToDraft ? 'authenticated' : 'mixed_or_exposed',
  }
}

Deno.serve(async (req: Request) => {
  const cors = handleCors(req)
  if (cors) return cors

  let env: CloudinaryEnv
  try {
    env = getCloudinaryEnv()
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : 'Cloudinary config missing.' },
      500
    )
  }

  let body: Record<string, unknown> = {}
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return jsonResponse({ error: 'Invalid JSON request payload.' }, 400)
  }

  const action = typeof body.action === 'string' ? body.action.trim() : 'verify_and_save'
  const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : ''

  // Narrow tombstone reconciliation worker: accepts active admin JWT OR verified internal cron secret ONLY
  if (action === 'reconcile_deleted_tombstones') {
    const hasCronHeader = Boolean((req.headers.get('x-ksa-cron-secret') || '').trim())
    let serviceClient = null
    let isCronMode = false

    if (hasCronHeader) {
      const cronAuth = await verifyTombstoneCronRequest(req)
      if (!cronAuth.authorized || !cronAuth.serviceClient) {
        return cronAuth.errorResponse!
      }
      serviceClient = cronAuth.serviceClient
      isCronMode = true
    } else {
      const { auth, errorResponse } = await requireActiveAdmin(req)
      if (errorResponse || !auth) return errorResponse!
      if (!auth.serviceClient) {
        return jsonResponse(
          { error: 'Trusted backend service client is required for tombstone reconciliation.' },
          500
        )
      }
      serviceClient = auth.serviceClient
    }

    const targetPid = UUID_REGEX.test(projectId) ? projectId : null
    const workerId = crypto.randomUUID()
    const { data: claimData, error: claimErr } = await serviceClient.rpc(
      'claim_deleted_project_tombstones_for_sweep',
      {
        p_project_id: targetPid,
        p_worker_id: workerId,
        p_force: !isCronMode && body.force === true,
        p_limit: 10,
        p_lease_seconds: 90,
      }
    )

    if (claimErr) {
      if (claimErr.code === '42883' || claimErr.code === 'PGRST202') {
        return jsonResponse(
          {
            error:
              'Database migration 006_lease_clock_and_deletion_authority.sql must be applied before tombstone reconciliation.',
          },
          503
        )
      }
      return jsonResponse(sanitizeDbError(claimErr, 'Unable to claim deleted project tombstones.'), 502)
    }

    const tombstones = Array.isArray(claimData?.tombstones)
      ? (claimData.tombstones as Array<Record<string, unknown>>)
      : []

    // Short-circuit cleanly without hitting Cloudinary Admin API when 0 tombstones were claimed
    if (tombstones.length === 0) {
      return jsonResponse({ ok: true, workerId, checked: 0, settled: [], pending: [] })
    }

    const deadlineMs = Date.now() + 40000
    const settled: string[] = []
    const pending: Array<{ projectId: string; remainingAssets: number; status: string; fenced?: boolean }> = []

    for (const tb of tombstones) {
      const tbPid = String(tb.project_id || '')
      if (!UUID_REGEX.test(tbPid)) continue

      if (Date.now() >= deadlineMs) {
        pending.push({ projectId: tbPid, remainingAssets: -1, status: 'deadline_deferred' })
        continue
      }

      const sweepRes = await sweepAndVerifyProjectBuckets(env, tbPid, {
        performDestroy: true,
        deadlineMs,
      })

      const { data: recRes, error: recErr } = await serviceClient.rpc(
        'reconcile_deleted_project_tombstone',
        {
          p_project_id: tbPid,
          p_worker_id: workerId,
          p_zero_assets_verified: sweepRes.ok,
          p_error_message: sweepRes.errors.join('; '),
        }
      )

      if (recErr?.code === '40001') {
        pending.push({
          projectId: tbPid,
          remainingAssets: sweepRes.remainingAssets,
          status: 'worker_fenced',
          fenced: true,
        })
      } else if (recErr) {
        pending.push({ projectId: tbPid, remainingAssets: sweepRes.remainingAssets, status: 'rpc_error' })
      } else if (recRes?.settled === true) {
        settled.push(tbPid)
      } else {
        pending.push({
          projectId: tbPid,
          remainingAssets: sweepRes.remainingAssets,
          status: String(recRes?.status || 'pending_reconcile'),
        })
      }
    }
    return jsonResponse({ ok: true, workerId, checked: tombstones.length, settled, pending })
  }

  const { auth, errorResponse } = await requireActiveAdmin(req)
  if (errorResponse || !auth) return errorResponse!

  if (!UUID_REGEX.test(projectId)) {
    return jsonResponse({ error: 'Valid project UUID is required.' }, 400)
  }

  const { data: projectRow, error: projectErr } = await auth.userClient
    .from('projects')
    .select(
      'id, title, publication_status, publication_generation, cover_image, active_publication_op_id, active_publication_state, active_publication_expires_at'
    )
    .eq('id', projectId)
    .maybeSingle()

  if (projectErr) {
    return jsonResponse(
      sanitizeDbError(projectErr, 'Unable to query target project record.'),
      502
    )
  }

  if (!projectRow) {
    // If a pre-issued upload signature completed after deletion, clean up the late orphan safely
    if (action === 'verify_and_save') {
      const publicId = typeof body.publicId === 'string' ? body.publicId.trim() : ''
      const version = Number(body.version)
      const cloudinarySignature =
        typeof body.cloudinarySignature === 'string' ? body.cloudinarySignature.trim() : ''
      const { data: tombstone } = await auth.userClient
        .from('deleted_project_tombstones')
        .select('project_id')
        .eq('project_id', projectId)
        .maybeSingle()

      if (
        tombstone &&
        isOwnedProjectPublicId(publicId, projectId) &&
        Number.isFinite(version) &&
        version > 0 &&
        cloudinarySignature &&
        (await verifyCloudinaryResponseSignature(publicId, Math.round(version), cloudinarySignature, env.apiSecret))
      ) {
 // SEC-15: Late uploads must not be destroyed by this request.
// Preserve the asset for controlled tombstone reconciliation.
        return jsonResponse(
          { error: 'Target project was already deleted; late uploaded asset was rejected.' },
          404
        )
      }
    }
    return jsonResponse({ error: 'Target project record was not found.' }, 404)
  }

  // --------------------------------------------------------------------------
  // Action 1: verify_and_save (Supports Draft & generation-aware Published adds/replaces)
  // --------------------------------------------------------------------------
  if (action === 'verify_and_save') {
    const maint = checkMutationMaintenanceGate()
    if (maint) return maint

    if (!auth.serviceClient) {
      return jsonResponse(
        { error: 'Trusted backend service client is required for asset registration.' },
        500
      )
    }

    const lockActive =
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
            'Project deletion or recovery lock is active. Wait for completion or storage reconciliation before adding or replacing media.',
        },
        409
      )
    }

    if (lockActive) {
      return jsonResponse(
        {
          ok: false,
          conflict: true,
          error:
            'A publication visibility transition is currently in progress. Wait for completion before adding or replacing media.',
        },
        409
      )
    }

    const publicId = typeof body.publicId === 'string' ? body.publicId.trim() : ''
    const cloudinarySignature =
      typeof body.cloudinarySignature === 'string' ? body.cloudinarySignature.trim() : ''
    const version = Number(body.version)
    const mediaType = typeof body.mediaType === 'string' ? body.mediaType.trim() : 'Image'
    const replaceMediaId =
      typeof body.replaceMediaId === 'string' ? body.replaceMediaId.trim() : ''
    const makeCover = body.makeCover === true
    const altInput = typeof body.alt === 'string' ? body.alt.trim().slice(0, 300) : ''
    const captionInput = typeof body.caption === 'string' ? body.caption.trim().slice(0, 500) : ''

    if (!ALLOWED_MEDIA_TYPES.has(mediaType)) {
      return jsonResponse({ error: 'Unsupported media category.' }, 400)
    }

    if (!isOwnedProjectPublicId(publicId, projectId)) {
      return jsonResponse(
        { error: 'Asset identifier does not match the target studio project scope.' },
        400
      )
    }

    const isVideo = mediaType === 'Video'
    const resourceType: 'image' | 'video' = isVideo ? 'video' : 'image'
    const expectedDeliveryType: 'authenticated' | 'upload' =
      projectRow.publication_status === 'Published' ? 'upload' : 'authenticated'

    if (!Number.isSafeInteger(version) || version <= 0 || !cloudinarySignature) {
      return jsonResponse({ error: 'Missing Cloudinary upload verification signature.' }, 400)
    }

    const sigValid = await verifyCloudinaryResponseSignature(
      publicId,
      Math.round(version),
      cloudinarySignature,
      env.apiSecret
    )
    if (!sigValid) {
      return jsonResponse(
        { error: 'Cloudinary upload signature verification failed. Asset registration rejected.' },
        400
      )
    }

    if (replaceMediaId && !UUID_REGEX.test(replaceMediaId)) {
      return jsonResponse({ error: 'Valid replacement media UUID required.' }, 400)
    }
    if (isVideo && makeCover) return jsonResponse({ error: 'Video cannot become cover.' }, 400)
    const lookup = await cloudinaryAdminRequest(
      env,
      `/resources/${resourceType}/${expectedDeliveryType}/${encodeURIComponent(publicId)}`,
      'GET'
    )
    if (!lookup.ok || !lookup.data) {
      console.error(
        JSON.stringify({
          event: 'cloudinary_reserved_asset_lookup_failed',
          operation: 'verify_and_save',
          resourceType,
          deliveryType: expectedDeliveryType,
          providerStatus: lookup.status ?? null,
        })
      )
      return jsonResponse({ error: 'Unable to verify reserved asset.' }, 409)
    }
    const d = lookup.data
    const assetId = typeof d.asset_id === 'string' ? d.asset_id.trim() : ''
    const format = String(d.format || '').toLowerCase()
    const bytes = Number(d.bytes)
    if (!assetId || d.public_id !== publicId || d.type !== expectedDeliveryType ||
        d.resource_type !== resourceType || Number(d.version) !== version ||
        !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > (isVideo ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES) ||
        !(isVideo ? ALLOWED_VIDEO_FORMATS : ALLOWED_IMAGE_FORMATS).has(format)) {
      return jsonResponse({ error: 'Verified asset metadata does not match upload.' }, 409)
    }
    const draftPublicId = deriveDraftPublicId(projectId, publicId,
      typeof body.draftPublicId === 'string' ? body.draftPublicId : null, '')
    const urls = buildCanonicalMediaUrls(env.cloudName, { publicId, resourceType,
      deliveryType: expectedDeliveryType, format, version })
    const dimension = (v: unknown) => Number.isSafeInteger(Number(v)) && Number(v) > 0 ? Number(v) : null
    const duration = d.duration == null ? null : Number(d.duration)
    if (duration !== null && (!Number.isFinite(duration) || duration < 0 || duration >= 10000000)) {
      return jsonResponse({ error: 'Invalid asset duration.' }, 400)
    }
    const { data: claim, error: claimErr } = await auth.serviceClient.rpc('mark_project_upload_registered', {
      p_project_id: projectId, p_public_id: publicId, p_draft_public_id: draftPublicId,
      p_admin_user_id: auth.user.id, p_asset_id: assetId, p_asset_version: version,
      p_resource_type: resourceType, p_delivery_type: expectedDeliveryType,
      p_replace_media_id: replaceMediaId || null,
    })
    if (claimErr || claim?.allowed !== true || claim.projectId !== projectId ||
        !UUID_REGEX.test(String(claim.authorizationId || '')) ||
        !UUID_REGEX.test(String(claim.registrationOperationId || '')) ||
        claim.registrationStatus !== 'registering' || claim.assetId !== assetId ||
        claim.assetVersion !== version || claim.reservedPublicId !== publicId ||
        claim.reservedDraftPublicId !== draftPublicId || claim.reservedResourceType !== resourceType ||
        claim.reservedDeliveryType !== expectedDeliveryType || claim.replaceMediaId !== (replaceMediaId || null)) {
      return jsonResponse({ error: 'Registration claim rejected or uncertain; asset preserved.' }, 409)
    }
    const { data: result, error: finalErr } = await auth.serviceClient.rpc('finalize_project_upload_registration', {
      p_project_id: projectId, p_authorization_id: claim.authorizationId,
      p_operation_id: claim.registrationOperationId, p_admin_user_id: auth.user.id,
      p_make_cover: makeCover,
      p_media: { type: mediaType, url: urls.url, thumbnail_url: urls.thumbnailUrl,
        poster_url: urls.posterUrl, cloudinary_asset_id: assetId, cloudinary_public_id: publicId,
        draft_cloudinary_public_id: draftPublicId, cloudinary_resource_type: resourceType,
        cloudinary_delivery_type: expectedDeliveryType, cloudinary_version: version,
        cloudinary_format: format, file_size_bytes: bytes, duration_seconds: duration,
        width: dimension(d.width), height: dimension(d.height), alt: altInput, caption: captionInput },
    })
    if (finalErr || result?.ok !== true || result.projectId !== projectId ||
        result.authorizationId !== claim.authorizationId || result.registrationOperationId !== claim.registrationOperationId ||
        result.media?.cloudinary_asset_id !== assetId || result.media?.project_id !== projectId ||
        !UUID_REGEX.test(String(result.media?.id || '')) ||
        (replaceMediaId && result.media.id !== replaceMediaId)) {
      return jsonResponse({ error: 'Registration outcome uncertain; reconciliation required. Asset preserved.' }, 409)
    }
    return jsonResponse({ media: result.media, replaced: result.replaced === true, coverUpdated: result.coverUpdated === true })
  }

  // --------------------------------------------------------------------------
  // Action 2: sync_visibility (Generation-based atomic publish / unpublish + durable DB lock)
  // --------------------------------------------------------------------------
  if (action === 'sync_visibility') {
    const maint = checkMutationMaintenanceGate()
    if (maint) return maint

    if (!auth.serviceClient) {
      return jsonResponse(
        { error: 'Trusted backend service client is required for publication finalization.' },
        500
      )
    }

    const targetStatus = body.targetStatus === 'Published' ? 'Published' : 'Draft'
    const operationId =
      typeof body.operationId === 'string' && UUID_REGEX.test(body.operationId.trim())
        ? body.operationId.trim()
        : crypto.randomUUID()

    const { data: acqRaw, error: acqErr } = await auth.userClient.rpc(
      'acquire_project_publication_op',
      {
        p_project_id: projectId,
        p_operation_id: operationId,
        p_target_status: targetStatus,
        p_ttl_seconds: 90,
      }
    )

    if (acqErr) {
      if (acqErr.code === '42883' || acqErr.code === 'PGRST202') {
        return jsonResponse(
          {
            ok: false,
            error:
              'Database migration 004_publication_generations_and_locks.sql must be applied before generation-based visibility transitions.',
          },
          500
        )
      }
      return jsonResponse(
        sanitizeDbError(acqErr, 'Unable to acquire project publication lock.'),
        502
      )
    }

    const acq = (acqRaw && typeof acqRaw === 'object' ? acqRaw : {}) as Record<string, unknown>

    // Idempotent replay of completed/compensated/expired operation UUID
    if (acq.replay === true) {
      const storedPayload =
        acq.resultPayload && typeof acq.resultPayload === 'object'
          ? (acq.resultPayload as Record<string, unknown>)
          : {}
      if (Object.keys(storedPayload).length > 0 && acq.opStatus !== 'expired_recovered') {
        return jsonResponse({
          ...storedPayload,
          operationId,
          idempotentReplay: true,
        })
      }
      return jsonResponse(
        {
          ok: false,
          operationId,
          publicationStatus: projectRow.publication_status,
          error: 'Previous publication operation expired before completion. Retry with a fresh request.',
        },
        409
      )
    }

    // Active lock held by another worker / request across any Edge isolate (including Delete or Reconciliation Gate)
    if (acq.conflict === true || acq.acquired !== true) {
      const reason = String(acq.reason || '')
      const msg =
        reason === 'project_deletion_active'
          ? 'Project deletion authority is currently active. Visibility transitions are blocked.'
          : reason === 'reconciliation_required_after_deletion_failure'
            ? 'Previous deletion operation failed or expired. Run storage reconciliation before publishing.'
            : 'Another publication or unpublication operation is currently active for this project. Retry once it finishes.'
      return jsonResponse(
        {
          ok: false,
          conflict: true,
          reason: reason || 'concurrent_operation_active',
          operationId,
          activeOpId: acq.activeOpId ?? null,
          activeTargetStatus: acq.activeTargetStatus ?? null,
          lockExpiresAt: acq.lockExpiresAt ?? null,
          publicationStatus: projectRow.publication_status,
          error: msg,
        },
        409
      )
    }

    const currentStatus = acq.currentStatus === 'Published' ? 'Published' : 'Draft'
    const currentGeneration = Number(acq.currentGeneration) || 0
    const targetGeneration = Number(acq.targetGeneration) || 0
    const generationToken = String(acq.generationToken || `g${targetGeneration}-gen`)
    const recoveredStaleOpId = acq.recoveredStaleOpId ? String(acq.recoveredStaleOpId) : null
    const mediaRows = Array.isArray(acq.media) ? (acq.media as Array<Record<string, unknown>>) : []
    const originalCoverObj =
      acq.coverImage && typeof acq.coverImage === 'object'
        ? (acq.coverImage as Record<string, unknown>)
        : {}

    const completeOperation = async ({
      finalStatus,
      publicationStatus,
      projectState,
      newGeneration,
      coverImage,
      mediaUpdates,
      resultPayload,
      errorMessage = '',
    }: {
      finalStatus: 'completed' | 'pending_cdn' | 'compensated' | 'failed'
      publicationStatus: 'Draft' | 'Published'
      projectState: 'idle' | 'published' | 'recovery_required' | 'partial_failure'
      newGeneration: number
      coverImage: Record<string, unknown>
      mediaUpdates: Array<Record<string, unknown>>
      resultPayload: Record<string, unknown>
      errorMessage?: string
    }) => {
      const { data: compData, error: compErr } = await auth.serviceClient!.rpc(
        'complete_project_publication_op',
        {
          p_project_id: projectId,
          p_operation_id: operationId,
          p_final_status: finalStatus,
          p_publication_status: publicationStatus,
          p_project_state: projectState,
          p_new_generation: newGeneration,
          p_cover_image: coverImage,
          p_media_updates: mediaUpdates,
          p_result_payload: resultPayload,
          p_error_message: errorMessage,
          p_admin_user_id: auth.user.id,
        }
      )

      if (compErr) {
        const isFenced = compErr.code === '40001'
        const isMissingRpc = compErr.code === '42883' || compErr.code === 'PGRST202'
        return {
          fenced: isFenced,
          error: isMissingRpc
            ? 'Database migration 006_lease_clock_and_deletion_authority.sql must be applied before finalizing publication.'
            : compErr.message || 'Unable to finalize publication operation.',
          data: null,
        }
      }
      return { fenced: false, error: '', data: compData }
    }

    // ------------------------------------------------------------------------
    // Idempotent Target-State Check (do NOT bump generation when cleanly synced!)
    // ------------------------------------------------------------------------
    const allAlreadyPublishedInGeneration =
      targetStatus === 'Published' &&
      currentStatus === 'Published' &&
      !recoveredStaleOpId &&
      mediaRows.length > 0 &&
      mediaRows.every(
        (r) =>
          r.cloudinary_delivery_type === 'upload' &&
          typeof r.cloudinary_public_id === 'string' &&
          r.cloudinary_public_id.includes('/pub/')
      )

    if (allAlreadyPublishedInGeneration) {
      const idemUrlsToCheck: Array<{
        url: string
        label: string
        publicId: string
        resourceType: 'image' | 'video'
      }> = []
      const idemVerifiedAssets: Array<Record<string, unknown>> = []

      for (const r of mediaRows) {
        const rtype: 'image' | 'video' =
          r.cloudinary_resource_type === 'video' || r.type === 'Video' ? 'video' : 'image'
        idemUrlsToCheck.push(
          ...buildPublicUrlsToCheckForRow(
            r,
            {
              url: String(r.url || ''),
              posterUrl: String(r.poster_url || ''),
            },
            rtype
          )
        )
        idemVerifiedAssets.push({
          mediaId: r.id,
          publicId: r.cloudinary_public_id,
          assetId: r.cloudinary_asset_id ?? null,
          resourceType: rtype,
          originDeliveryType: 'upload',
          version: Number(r.cloudinary_version) || 1,
          format: String(r.cloudinary_format || ''),
          publicOriginRemoved: false,
        })
      }

      const idemProbes = await Promise.all(
        idemUrlsToCheck.map(async (u) => {
          try {
            const resp = await fetch(u.url, { method: 'HEAD' })
            return { ...u, ok: resp.ok, status: resp.status }
          } catch {
            return { ...u, ok: false, status: 0 }
          }
        })
      )

      if (idemProbes.every((p) => p.ok)) {
        const idemPayload = {
          ok: true,
          idempotent: true,
          operationId,
          projectId,
          publicationStatus: 'Published',
          publicationGeneration: currentGeneration,
          deliveryType: 'upload',
          mediaVisibilityState: 'public',
          assetsLockedToDraft: false,
          compensatedToDraft: false,
          partialFailure: false,
          transitionedCount: 0,
          originVerified: true,
          verifiedAssets: idemVerifiedAssets,
          mediaDeliveryPending: false,
          invalidationRequested: false,
          invalidationStatus: 'public',
          pendingUrls: [],
          previousPublicUrls: [],
          coverImage: originalCoverObj,
          updatedMediaCount: 0,
        }

        const compRes = await completeOperation({
          finalStatus: 'completed',
          publicationStatus: 'Published',
          projectState: 'published',
          newGeneration: currentGeneration,
          coverImage: originalCoverObj,
          mediaUpdates: [],
          resultPayload: idemPayload,
        })

        if (compRes.fenced) {
          return jsonResponse(
            {
              ok: false,
              conflict: true,
              fenced: true,
              error: 'Stale worker fenced by a newer publication operation.',
            },
            409
          )
        }
        return jsonResponse(idemPayload)
      }
      // If any URL wasn't healthy on idempotent probe, fall through and heal into targetGeneration
    }

    // ------------------------------------------------------------------------
    // When Unpublishing, hide from public DB queries immediately (fenced by opId)
    // ------------------------------------------------------------------------
    if (targetStatus === 'Draft' && currentStatus === 'Published') {
      const { error: earlyDraftErr } = await auth.userClient.rpc(
        'set_project_early_draft_during_op',
        {
          p_project_id: projectId,
          p_operation_id: operationId,
        }
      )
      if (earlyDraftErr) {
        const isFenced = earlyDraftErr.code === '40001'
        return jsonResponse(
          sanitizeDbError(earlyDraftErr, 'Unable to hide project before unpublish.'),
          isFenced ? 409 : 502
        )
      }
    }

    // ------------------------------------------------------------------------
    // Transition each media asset using Unique Generation Identities
    // ------------------------------------------------------------------------
    const failedAssets: Array<{ mediaId: string; publicId: string; error: string }> = []
    const verifiedAssets: Array<Record<string, unknown>> = []
    const mediaUpdates: Array<Record<string, unknown>> = []
    const updatedRowById = new Map<string, Record<string, unknown>>()
    const promotedTargetsByMediaId = new Map<string, string>()
    const previousPublicUrlsToCheck: string[] = []
    const publishUrlsToCheck: Array<{
      url: string
      label: string
      publicId: string
      resourceType: 'image' | 'video'
    }> = []
    let transitionedCount = 0

    for (const row of mediaRows) {
      const mediaId = String(row.id || '')
      const curPublicId = typeof row.cloudinary_public_id === 'string' ? row.cloudinary_public_id : ''
      if (!mediaId || !curPublicId) continue

      const resourceType: 'image' | 'video' =
        row.cloudinary_resource_type === 'video' || row.type === 'Video' ? 'video' : 'image'
      const currentType: 'authenticated' | 'upload' =
        row.cloudinary_delivery_type === 'upload' ? 'upload' : 'authenticated'
      const draftPublicId = deriveDraftPublicId(
        projectId,
        curPublicId,
        typeof row.draft_cloudinary_public_id === 'string' ? row.draft_cloudinary_public_id : null,
        mediaId
      )
      const retiredList = Array.isArray(row.retired_public_ids)
        ? (row.retired_public_ids as unknown[]).filter((x): x is string => typeof x === 'string')
        : []
      const retiredSet = new Set(retiredList)

      if (targetStatus === 'Draft') {
        previousPublicUrlsToCheck.push(...buildRetiredPublicUrlsForRow(row))
      }

      const candidateTargetPid =
        targetStatus === 'Published'
          ? derivePublishedPublicId(projectId, generationToken, draftPublicId, mediaId)
          : draftPublicId

      if (targetStatus === 'Published' && retiredSet.has(candidateTargetPid)) {
        failedAssets.push({
          mediaId,
          publicId: candidateTargetPid,
          error: 'Safety assertion blocked reuse of a retired public identity.',
        })
        continue
      }

      const candidateTargetType: 'upload' | 'authenticated' =
        targetStatus === 'Published' ? 'upload' : 'authenticated'

      // Locate live asset on Cloudinary (covers normal flow + crash recovery from prior stale op)
      const candidateLocations: Array<{ publicId: string; deliveryType: 'authenticated' | 'upload' }> = [
        { publicId: curPublicId, deliveryType: currentType },
        { publicId: draftPublicId, deliveryType: 'authenticated' },
        { publicId: curPublicId, deliveryType: currentType === 'upload' ? 'authenticated' : 'upload' },
        { publicId: candidateTargetPid, deliveryType: candidateTargetType },
      ]
      for (let i = retiredList.length - 1; i >= Math.max(0, retiredList.length - 3); i -= 1) {
        candidateLocations.push({ publicId: retiredList[i], deliveryType: 'upload' })
      }

      const located = await resolveCloudinaryResourceCandidates(env, resourceType, candidateLocations)
      if (!located.found || !located.data) {
        failedAssets.push({
          mediaId,
          publicId: curPublicId,
          error: 'Cloudinary asset could not be located in storage.',
        })
        continue
      }

      // Guard immutable asset_id before mutating public IDs
      const expectedAssetId =
        typeof row.cloudinary_asset_id === 'string' && row.cloudinary_asset_id.trim()
          ? row.cloudinary_asset_id.trim()
          : null
      const locatedAssetId =
        typeof located.data.asset_id === 'string' && located.data.asset_id.trim()
          ? located.data.asset_id.trim()
          : null
      if (expectedAssetId && locatedAssetId && expectedAssetId !== locatedAssetId) {
        failedAssets.push({
          mediaId,
          publicId: located.publicId,
          error: 'Cloudinary immutable asset_id mismatch prevented transition.',
        })
        continue
      }

      if (located.publicId !== candidateTargetPid || located.deliveryType !== candidateTargetType) {
        // Pre-mutation lease check prevents expired/displaced workers from executing external Cloudinary renames
        const lease = await assertOperationLeaseHeld(
  auth.userClient,
  auth.serviceClient!,
  auth.user.id,
  projectId,
  operationId
)
        if (!lease.held) {
          return jsonResponse(
            {
              ok: false,
              conflict: true,
              fenced: true,
              fencedBeforeExternalMutation: true,
              operationId,
              publicationStatus: projectRow.publication_status,
              error: lease.error,
            },
            409
          )
        }

        const moveRes = await cloudinarySignedUploadCall(env, resourceType, 'rename', {
          from_public_id: located.publicId,
          to_public_id: candidateTargetPid,
          type: located.deliveryType!,
          to_type: candidateTargetType,
          overwrite: true,
          invalidate: true,
        })

        if (!moveRes.ok) {
          failedAssets.push({
            mediaId,
            publicId: curPublicId,
            error: `Cloudinary rename failed (HTTP ${moveRes.status}).`,
          })
          continue
        }
      }

      if (targetStatus === 'Published') {
        promotedTargetsByMediaId.set(mediaId, candidateTargetPid)
      }

      // Verify target origin state AND verify retired/source origin removal
      const oldPubToConfirmRemoved =
        candidateTargetType === 'authenticated'
          ? located.deliveryType === 'upload'
            ? located.publicId
            : curPublicId.includes('/pub/')
              ? curPublicId
              : ''
          : ''

      const [verifyTarget, verifyOldPubRemoved] = await Promise.all([
        cloudinaryAdminRequest(
          env,
          `/resources/${resourceType}/${candidateTargetType}/${encodeURIComponent(candidateTargetPid)}`
        ),
        oldPubToConfirmRemoved
          ? cloudinaryAdminRequest(
              env,
              `/resources/${resourceType}/upload/${encodeURIComponent(oldPubToConfirmRemoved)}`
            )
          : Promise.resolve({ ok: false, status: 404, data: {} }),
      ])

      if (
        !verifyTarget.ok ||
        String(verifyTarget.data.type || '') !== candidateTargetType ||
        String(verifyTarget.data.public_id || '') !== candidateTargetPid
      ) {
        failedAssets.push({
          mediaId,
          publicId: candidateTargetPid,
          error: `Cloudinary origin did not confirm ${candidateTargetType} identity ${candidateTargetPid}.`,
        })
        continue
      }

      const verifiedAssetId =
        typeof verifyTarget.data.asset_id === 'string' && verifyTarget.data.asset_id.trim()
          ? verifyTarget.data.asset_id.trim()
          : locatedAssetId || expectedAssetId

      if (expectedAssetId && verifiedAssetId && expectedAssetId !== verifiedAssetId) {
        failedAssets.push({
          mediaId,
          publicId: candidateTargetPid,
          error: 'Cloudinary asset_id changed unexpectedly after rename.',
        })
        continue
      }

      const publicOriginRemoved =
        candidateTargetType === 'upload' ? false : verifyOldPubRemoved.status === 404

      if (candidateTargetType === 'authenticated' && !publicOriginRemoved) {
        failedAssets.push({
          mediaId,
          publicId: oldPubToConfirmRemoved,
          error: 'Retired public Cloudinary origin copy still exists.',
        })
        continue
      }

      const resolvedVersion =
        Number(verifyTarget.data.version) > 0
          ? Math.round(Number(verifyTarget.data.version))
          : Number(row.cloudinary_version) > 0
            ? Number(row.cloudinary_version)
            : 1
      const resolvedFormat =
        typeof verifyTarget.data.format === 'string' && verifyTarget.data.format
          ? verifyTarget.data.format.toLowerCase()
          : String(row.cloudinary_format || '')
      const verifiedWidth =
        Number(verifyTarget.data.width) > 0
          ? Math.round(Number(verifyTarget.data.width))
          : row.width
      const verifiedHeight =
        Number(verifyTarget.data.height) > 0
          ? Math.round(Number(verifyTarget.data.height))
          : row.height

      const urls = buildCanonicalMediaUrls(env.cloudName, {
        publicId: candidateTargetPid,
        resourceType,
        deliveryType: candidateTargetType,
        format: resolvedFormat,
        version: resolvedVersion,
      })

      const nextRetiredIds = mergeRetiredPublicIds(
        retiredList,
        located.publicId !== candidateTargetPid && located.publicId.includes('/pub/')
          ? located.publicId
          : null,
        curPublicId !== candidateTargetPid && curPublicId.includes('/pub/') ? curPublicId : null
      )

      const rowGeneration = targetStatus === 'Published' ? targetGeneration : currentGeneration
      const mediaUpdate = {
        id: mediaId,
        url: urls.url,
        thumbnail_url: urls.thumbnailUrl,
        poster_url: urls.posterUrl,
        cloudinary_asset_id: verifiedAssetId,
        cloudinary_public_id: candidateTargetPid,
        draft_cloudinary_public_id: draftPublicId,
        cloudinary_delivery_type: candidateTargetType,
        cloudinary_version: resolvedVersion,
        cloudinary_format: resolvedFormat,
        publication_generation: rowGeneration,
        retired_public_ids: nextRetiredIds,
        width: verifiedWidth,
        height: verifiedHeight,
      }
      mediaUpdates.push(mediaUpdate)
      updatedRowById.set(mediaId, { ...row, ...mediaUpdate })

      if (targetStatus === 'Published') {
        publishUrlsToCheck.push(
          ...buildPublicUrlsToCheckForRow({ ...row, ...mediaUpdate }, urls, resourceType)
        )
      }

      verifiedAssets.push({
        mediaId,
        publicId: candidateTargetPid,
        retiredFromPublicId:
          located.publicId !== candidateTargetPid ? located.publicId : null,
        assetId: verifiedAssetId,
        resourceType,
        originDeliveryType: String(verifyTarget.data.type || candidateTargetType),
        version: resolvedVersion,
        format: resolvedFormat,
        publicOriginRemoved,
      })

      transitionedCount += 1
    }

    // ------------------------------------------------------------------------
    // Partial Failure Handling & Safe Compensation
    // ------------------------------------------------------------------------
    if (failedAssets.length > 0) {
      if (targetStatus === 'Published') {
const compensation = await compensateGenerationToAuthenticated(
  env,
  auth.userClient,
  auth.serviceClient!,
  auth.user.id,
  projectId,
          operationId,
          mediaRows,
          promotedTargetsByMediaId,
          currentGeneration,
          originalCoverObj
        )
        if (compensation.fencedDuringCompensation) {
          return jsonResponse(
            {
              ok: false,
              conflict: true,
              fenced: true,
              fencedBeforeExternalMutation: true,
              operationId,
              error: 'Worker lease expired or was replaced before compensation completed.',
            },
            409
          )
        }
        const failErr = compensation.assetsLockedToDraft
          ? 'One or more assets failed generation transition; promoted assets were compensated back to private Draft storage.'
          : 'One or more assets failed transition and some could not be locked back to private Draft. Use Revert to Draft or Sync Storage.'
        const failPayload = {
          ok: false,
          operationId,
          projectId,
          publicationStatus: 'Draft',
          publicationGeneration: currentGeneration,
          mediaDeliveryPending: false,
          partialFailure: true,
          compensatedToDraft: true,
          assetsLockedToDraft: compensation.assetsLockedToDraft,
          mediaVisibilityState: compensation.mediaVisibilityState,
          error: failErr,
          transitionedCount,
          failedAssets,
          failedCompensations: compensation.failedCompensations,
          verifiedAssets,
          coverImage: compensation.coverImage,
        }

        const compRes = await completeOperation({
          finalStatus: compensation.assetsLockedToDraft ? 'compensated' : 'failed',
          publicationStatus: 'Draft',
          projectState: compensation.assetsLockedToDraft ? 'idle' : 'partial_failure',
          newGeneration: currentGeneration,
          coverImage: compensation.coverImage,
          mediaUpdates: compensation.mediaUpdates,
          resultPayload: failPayload,
          errorMessage: failErr,
        })
        if (compRes.fenced) {
          return jsonResponse(
            { ok: false, conflict: true, fenced: true, error: compRes.error },
            409
          )
        }
        return jsonResponse(failPayload, 502)
      }

      const unpubFailErr =
        'Project is hidden from public database queries, but one or more Cloudinary assets failed lockdown. Retry Sync Storage.'
      const unpubFailPayload = {
        ok: false,
        operationId,
        projectId,
        publicationStatus: 'Draft',
        publicationGeneration: currentGeneration,
        mediaDeliveryPending: false,
        partialFailure: true,
        compensatedToDraft: false,
        assetsLockedToDraft: false,
        mediaVisibilityState: 'mixed_or_exposed',
        error: unpubFailErr,
        transitionedCount,
        failedAssets,
        verifiedAssets,
        coverImage: originalCoverObj,
      }
      const compRes = await completeOperation({
        finalStatus: 'failed',
        publicationStatus: 'Draft',
        projectState: 'partial_failure',
        newGeneration: currentGeneration,
        coverImage: originalCoverObj,
        mediaUpdates,
        resultPayload: unpubFailPayload,
        errorMessage: unpubFailErr,
      })
      if (compRes.fenced) {
        return jsonResponse(
          { ok: false, conflict: true, fenced: true, error: compRes.error },
          409
        )
      }
      return jsonResponse(unpubFailPayload, 502)
    }

    // ------------------------------------------------------------------------
    // Verify New Public Generation CDN Delivery BEFORE Marking Published
    // ------------------------------------------------------------------------
    if (targetStatus === 'Published' && publishUrlsToCheck.length > 0) {
      const maxWaitMs = 24000
      const stepMs = 2000
      const pubStart = Date.now()
      let pendingPublicUrls: Array<{
        url: string
        label: string
        status: number
        xCache: string | null
        age: string | null
        xCldError: string | null
      }> = []

      while (true) {
        const checks = await Promise.all(
          publishUrlsToCheck.map(async (entry) => {
            try {
              const r = await fetch(entry.url, { method: 'HEAD' })
              return {
                ...entry,
                status: r.status,
                ready: r.ok,
                xCache: r.headers.get('x-cache'),
                age: r.headers.get('age'),
                xCldError: r.headers.get('x-cld-error'),
              }
            } catch {
              return {
                ...entry,
                status: 0,
                ready: false,
                xCache: null,
                age: null,
                xCldError: null,
              }
            }
          })
        )
        pendingPublicUrls = checks
          .filter((c) => !c.ready)
          .map((c) => ({
            url: c.url,
            label: c.label,
            status: c.status,
            xCache: c.xCache,
            age: c.age,
            xCldError: c.xCldError,
          }))

        if (pendingPublicUrls.length === 0 || Date.now() - pubStart >= maxWaitMs) {
          break
        }
        await new Promise((r) => setTimeout(r, stepMs))
      }

      if (pendingPublicUrls.length > 0) {
const compensation = await compensateGenerationToAuthenticated(
  env,
  auth.userClient,
  auth.serviceClient!,
  auth.user.id,
  projectId,
          operationId,
          mediaRows,
          promotedTargetsByMediaId,
          currentGeneration,
          originalCoverObj
        )
        if (compensation.fencedDuringCompensation) {
          return jsonResponse(
            {
              ok: false,
              conflict: true,
              fenced: true,
              fencedBeforeExternalMutation: true,
              operationId,
              error: 'Worker lease expired or was replaced before compensation completed.',
            },
            409
          )
        }
        const pendingPayload = {
          ok: false,
          operationId,
          mediaDeliveryPending: true,
          partialFailure: false,
          projectId,
          publicationStatus: 'Draft',
          publicationGeneration: currentGeneration,
          deliveryType: compensation.assetsLockedToDraft ? 'authenticated' : 'mixed',
          compensatedToDraft: true,
          assetsLockedToDraft: compensation.assetsLockedToDraft,
          mediaVisibilityState: compensation.mediaVisibilityState,
          originVerified: true,
          verifiedAssets,
          transitionedCount,
          pendingUrls: pendingPublicUrls.map((p) => p.url),
          pendingDetails: pendingPublicUrls,
          failedCompensations: compensation.failedCompensations,
          coverImage: compensation.coverImage,
        }

        const compRes = await completeOperation({
          finalStatus: 'pending_cdn',
          publicationStatus: 'Draft',
          projectState: compensation.assetsLockedToDraft ? 'idle' : 'partial_failure',
          newGeneration: currentGeneration,
          coverImage: compensation.coverImage,
          mediaUpdates: compensation.mediaUpdates,
          resultPayload: pendingPayload,
          errorMessage: 'Public generation CDN verification timed out; compensated back to Draft.',
        })
        if (compRes.fenced) {
          return jsonResponse(
            { ok: false, conflict: true, fenced: true, error: compRes.error },
            409
          )
        }
        return jsonResponse(pendingPayload)
      }
    }

    // ------------------------------------------------------------------------
    // Sync Cover Metadata & Commit Atomic Operation Completion
    // ------------------------------------------------------------------------
    let nextCover = { ...originalCoverObj }
    const srcCoverId =
      typeof originalCoverObj.source_media_id === 'string' ? originalCoverObj.source_media_id : ''
    if (srcCoverId && updatedRowById.has(srcCoverId)) {
      const m = updatedRowById.get(srcCoverId)!
      nextCover = {
        ...originalCoverObj,
        url: m.url,
        thumbnail_url: m.thumbnail_url || m.url,
        alt: (typeof m.alt === 'string' && m.alt) || originalCoverObj.alt || acq.projectTitle,
        width: m.width || originalCoverObj.width || 1600,
        height: m.height || originalCoverObj.height || 1067,
        cloudinary_asset_id: m.cloudinary_asset_id,
        cloudinary_public_id: m.cloudinary_public_id,
        cloudinary_resource_type: m.cloudinary_resource_type,
        cloudinary_delivery_type: targetStatus === 'Published' ? 'upload' : 'authenticated',
        cloudinary_version: m.cloudinary_version,
        cloudinary_format: m.cloudinary_format,
        publication_generation: targetStatus === 'Published' ? targetGeneration : currentGeneration,
      }
    }

    // Check immediate CDN lockdown status on retired public URLs when reverting to Draft
    const pendingUrls: string[] = []
    if (targetStatus === 'Draft' && previousPublicUrlsToCheck.length > 0) {
      const lockdownProbes = await Promise.all(
        previousPublicUrlsToCheck.map(async (prevUrl) => {
          try {
            const probe = await fetch(prevUrl, { method: 'HEAD' })
            return { url: prevUrl, ok: probe.ok }
          } catch {
            return { url: prevUrl, ok: false }
          }
        })
      )
      for (const p of lockdownProbes) {
        if (p.ok) pendingUrls.push(p.url)
      }
    }

    const finalGen = targetStatus === 'Published' ? targetGeneration : currentGeneration
    const finalPayload = {
      ok: true,
      operationId,
      projectId,
      publicationStatus: targetStatus,
      publicationGeneration: finalGen,
      generationToken: targetStatus === 'Published' ? generationToken : null,
      deliveryType: targetStatus === 'Published' ? 'upload' : 'authenticated',
      mediaVisibilityState: targetStatus === 'Published' ? 'public' : 'authenticated',
      assetsLockedToDraft: targetStatus === 'Draft',
      compensatedToDraft: false,
      partialFailure: false,
      transitionedCount,
      originVerified: true,
      verifiedAssets,
      mediaDeliveryPending: false,
      invalidationRequested: targetStatus === 'Draft' && transitionedCount > 0,
      invalidationStatus:
        targetStatus === 'Draft'
          ? pendingUrls.length === 0
            ? 'purged'
            : 'propagating'
          : 'public',
      pendingUrls,
      previousPublicUrls: previousPublicUrlsToCheck,
      coverImage: nextCover,
      updatedMediaCount: mediaUpdates.length,
    }

    const compRes = await completeOperation({
      finalStatus: 'completed',
      publicationStatus: targetStatus,
      projectState: targetStatus === 'Published' ? 'published' : 'idle',
      newGeneration: finalGen,
      coverImage: nextCover,
      mediaUpdates,
      resultPayload: finalPayload,
    })

    if (compRes.fenced) {
      return jsonResponse(
        { ok: false, conflict: true, fenced: true, error: compRes.error },
        409
      )
    }
    if (compRes.error) {
      return jsonResponse({ ok: false, error: compRes.error }, 500)
    }

    return jsonResponse(finalPayload)
  }

  // --------------------------------------------------------------------------
  // Action 2b: check_cdn_lockdown (probe exact retired URLs + CDN cache headers)
  // --------------------------------------------------------------------------
  if (action === 'check_cdn_lockdown') {
    const rawUrls = Array.isArray(body.urls) ? body.urls : []
    const safeUrls = rawUrls
      .filter(
        (u): u is string =>
          typeof u === 'string' &&
          u.startsWith(`https://res.cloudinary.com/${env.cloudName}/`) &&
          u.includes('/upload/')
      )
      .slice(0, 30)

    const results: Array<{
      url: string
      status: number
      locked: boolean
      xCache: string | null
      cfCacheStatus: string | null
      age: string | null
      xCldError: string | null
    }> = []

    for (const url of safeUrls) {
      try {
        const res = await fetch(url, { method: 'GET' })
        results.push({
          url,
          status: res.status,
          locked: !res.ok,
          xCache: res.headers.get('x-cache'),
          cfCacheStatus: res.headers.get('cf-cache-status'),
          age: res.headers.get('age'),
          xCldError: res.headers.get('x-cld-error'),
        })
      } catch {
        results.push({
          url,
          status: 0,
          locked: false,
          xCache: null,
          cfCacheStatus: null,
          age: null,
          xCldError: null,
        })
      }
    }

    const pendingUrls = results.filter((r) => !r.locked).map((r) => r.url)
    return jsonResponse({
      ok: true,
      projectId,
      allLocked: pendingUrls.length === 0,
      pendingUrls,
      results,
    })
  }

  // --------------------------------------------------------------------------
  // Action 3: reconcile_project (cleanup orphan + retired Cloudinary uploads across generations)
  // --------------------------------------------------------------------------
  if (action === 'reconcile_project') {
    // SEC-17: No snapshot-based destruction or recovery without exclusive authority.
    return jsonResponse({ ok: false, error: 'Project storage reconciliation is temporarily unavailable pending controlled recovery.' }, 503)
  }

  return jsonResponse({ error: 'Unsupported verify-asset action.' }, 400)
})

// SEC-17c: Internal (non-routed) recovery helper wired to the Migration 006
// controlled registration recovery RPCs. Intentionally NOT exposed as an HTTP
// action until I3 + I4 and isolated staging verification pass.
type RegistrationRecoveryRpcClient = {
  rpc: (fn: string, params: Record<string, unknown>) => Promise<{
    data: unknown
    error: { code?: string; message?: string } | null
  }>
}

export async function recoverFencedUploadRegistrationInternal(params: {
  serviceClient: RegistrationRecoveryRpcClient
  projectId: string
  authorizationId: string
  expectedOperationId: string
  adminUserId: string
  verifyOriginAsset: (expected: {
    publicId: string
    draftPublicId: string
    resourceType: 'image' | 'video'
    deliveryType: 'authenticated' | 'upload'
    assetId: string
    assetVersion: number
  }) => Promise<
    | { outcome: 'matched_completed'; media: Record<string, unknown>; makeCover?: boolean }
    | { outcome: 'already_registered' }
    | { outcome: 'identity_mismatch'; errorMessage: string }
    | { outcome: 'asset_not_found'; errorMessage: string }
    | { outcome: 'uncertain'; errorMessage: string }
  >
}): Promise<{ ok: boolean; status: string; data?: Record<string, unknown>; error?: string }> {
  const { data: acqRaw, error: acqErr } = await params.serviceClient.rpc(
    'acquire_project_upload_registration_recovery',
    {
      p_project_id: params.projectId,
      p_authorization_id: params.authorizationId,
      p_expected_operation_id: params.expectedOperationId,
      p_admin_user_id: params.adminUserId,
      p_ttl_seconds: 90,
    }
  )

  if (acqErr) {
    return { ok: false, status: 'acquire_failed', error: acqErr.message || 'Recovery acquire rejected.' }
  }

  const acq = (acqRaw && typeof acqRaw === 'object' ? acqRaw : {}) as Record<string, unknown>
  if (acq.alreadyCompleted === true) {
    return { ok: true, status: 'already_registered', data: acq }
  }
  if (acq.acquired !== true || typeof acq.recoveryOperationId !== 'string') {
    return { ok: false, status: String(acq.reason || 'conflict'), data: acq }
  }

  // Never destroy assets or release recovery authority in a finally block.
  let verification:
    | { outcome: 'matched_completed'; media: Record<string, unknown>; makeCover?: boolean }
    | { outcome: 'already_registered' }
    | { outcome: 'identity_mismatch'; errorMessage: string }
    | { outcome: 'asset_not_found'; errorMessage: string }
    | { outcome: 'uncertain'; errorMessage: string }

  try {
    verification = await params.verifyOriginAsset({
      publicId: String(acq.publicId || ''),
      draftPublicId: String(acq.draftPublicId || ''),
      resourceType: acq.resourceType === 'video' ? 'video' : 'image',
      deliveryType: acq.deliveryType === 'upload' ? 'upload' : 'authenticated',
      assetId: String(acq.assetId || ''),
      assetVersion: Number(acq.assetVersion || 0),
    })
  } catch {
    verification = {
      outcome: 'uncertain',
      errorMessage: 'Origin verification failed or timed out; recovery lock retained.',
    }
  }

  const { data: compRaw, error: compErr } = await params.serviceClient.rpc(
    'complete_project_upload_registration_recovery',
    {
      p_project_id: params.projectId,
      p_authorization_id: params.authorizationId,
      p_recovery_operation_id: acq.recoveryOperationId,
      p_admin_user_id: params.adminUserId,
      p_outcome: verification.outcome,
      p_media: verification.outcome === 'matched_completed' ? verification.media : null,
      p_make_cover: verification.outcome === 'matched_completed' ? Boolean(verification.makeCover) : false,
      p_error_message:
        'errorMessage' in verification ? verification.errorMessage : '',
    }
  )

  if (compErr) {
    return { ok: false, status: 'completion_fenced', error: compErr.message || 'Recovery completion fenced.' }
  }

  const comp = (compRaw && typeof compRaw === 'object' ? compRaw : {}) as Record<string, unknown>
  return {
    ok: comp.ok === true,
    status: String(comp.outcome || comp.registrationStatus || 'recovery_required'),
    data: comp,
  }
}

// SEC-17b (I3): Internal (non-routed) media deletion recovery helper.
// Intentionally NOT exposed over HTTP while reconcile_project returns 503.
export async function recoverMediaDeletionOpInternal(params: {
  serviceClient: RegistrationRecoveryRpcClient
  projectId: string
  mediaId: string
  operationId: string
  adminUserId: string
  verifyAllVariantsAbsent: (expected: {
    assetId: string | null
    publicId: string | null
    draftPublicId: string | null
    resourceType: 'image' | 'video'
    deliveryType: 'authenticated' | 'upload'
  }) => Promise<
    | { outcome: 'verified_absent_completed'; checkedVariants: string[]; assetId: string | null }
    | { outcome: 'asset_exists_retry_required'; errorMessage: string }
    | { outcome: 'identity_mismatch'; errorMessage: string }
    | { outcome: 'uncertain'; errorMessage: string }
  >
}): Promise<{ ok: boolean; status: string; data?: Record<string, unknown>; error?: string }> {
  const { data: acqRaw, error: acqErr } = await params.serviceClient.rpc(
    'acquire_media_deletion_recovery_op',
    {
      p_project_id: params.projectId,
      p_media_id: params.mediaId,
      p_operation_id: params.operationId,
      p_admin_user_id: params.adminUserId,
      p_ttl_seconds: 90,
    }
  )
  if (acqErr) return { ok: false, status: 'acquire_failed', error: acqErr.message }
  const acq = (acqRaw && typeof acqRaw === 'object' ? acqRaw : {}) as Record<string, unknown>
  if (acq.alreadyCompleted === true) return { ok: true, status: 'verified_absent_completed', data: acq }
  if (acq.acquired !== true || typeof acq.recoveryOperationId !== 'string') {
    return { ok: false, status: String(acq.reason || 'conflict'), data: acq }
  }

  let check:
    | { outcome: 'verified_absent_completed'; checkedVariants: string[]; assetId: string | null }
    | { outcome: 'asset_exists_retry_required'; errorMessage: string }
    | { outcome: 'identity_mismatch'; errorMessage: string }
    | { outcome: 'uncertain'; errorMessage: string }
  try {
    check = await params.verifyAllVariantsAbsent({
      assetId: typeof acq.cloudinaryAssetId === 'string' ? acq.cloudinaryAssetId : null,
      publicId: typeof acq.cloudinaryPublicId === 'string' ? acq.cloudinaryPublicId : null,
      draftPublicId: typeof acq.draftCloudinaryPublicId === 'string' ? acq.draftCloudinaryPublicId : null,
      resourceType: acq.cloudinaryResourceType === 'video' ? 'video' : 'image',
      deliveryType: acq.cloudinaryDeliveryType === 'upload' ? 'upload' : 'authenticated',
    })
  } catch {
    check = { outcome: 'uncertain', errorMessage: 'Origin absence check failed; recovery lock retained.' }
  }

  const { data: compRaw, error: compErr } = await params.serviceClient.rpc(
    'complete_media_deletion_recovery_op',
    {
      p_project_id: params.projectId,
      p_media_id: params.mediaId,
      p_operation_id: params.operationId,
      p_recovery_operation_id: acq.recoveryOperationId,
      p_admin_user_id: params.adminUserId,
      p_outcome: check.outcome,
      p_evidence:
        check.outcome === 'verified_absent_completed'
          ? { allVariantsAbsentConfirmed: true, checkedVariants: check.checkedVariants, assetId: check.assetId }
          : {},
      p_error_message: 'errorMessage' in check ? check.errorMessage : '',
    }
  )
  if (compErr) return { ok: false, status: 'completion_fenced', error: compErr.message }
  const comp = (compRaw && typeof compRaw === 'object' ? compRaw : {}) as Record<string, unknown>
  return { ok: comp.ok === true, status: String(comp.outcome || comp.status || 'recovery_required'), data: comp }
}

// SEC-17d (I4): Internal (non-routed) retired asset cleanup helper.
export async function cleanupRetiredAssetInternal(params: {
  serviceClient: RegistrationRecoveryRpcClient
  projectId: string
  operationId: string
  adminUserId: string
  cloudinaryAssetId: string
  cloudinaryPublicId: string
  resourceType: 'image' | 'video'
  deliveryType: 'authenticated' | 'upload'
  cloudinaryVersion?: number | null
  sourceMediaId?: string | null
  executeVerifiedDestroy: () => Promise<
    | { outcome: 'completed'; assetId: string; checkedVariants: string[] }
    | { outcome: 'cancelled_unstarted'; errorMessage: string }
    | { outcome: 'recovery_required'; errorMessage: string }
  >
}): Promise<{ ok: boolean; status: string; data?: Record<string, unknown>; error?: string }> {
  const { data: acqRaw, error: acqErr } = await params.serviceClient.rpc(
    'acquire_retired_asset_cleanup_op',
    {
      p_project_id: params.projectId,
      p_operation_id: params.operationId,
      p_admin_user_id: params.adminUserId,
      p_cloudinary_asset_id: params.cloudinaryAssetId,
      p_cloudinary_public_id: params.cloudinaryPublicId,
      p_resource_type: params.resourceType,
      p_delivery_type: params.deliveryType,
      p_cloudinary_version: params.cloudinaryVersion ?? null,
      p_source_media_id: params.sourceMediaId ?? null,
      p_ttl_seconds: 90,
    }
  )
  if (acqErr) return { ok: false, status: 'acquire_failed', error: acqErr.message }
  const acq = (acqRaw && typeof acqRaw === 'object' ? acqRaw : {}) as Record<string, unknown>
  if (acq.alreadyCompleted === true) return { ok: true, status: 'completed', data: acq }
  if (acq.acquired !== true) return { ok: false, status: String(acq.reason || 'conflict'), data: acq }

  let outcome:
    | { outcome: 'completed'; assetId: string; checkedVariants: string[] }
    | { outcome: 'cancelled_unstarted'; errorMessage: string }
    | { outcome: 'recovery_required'; errorMessage: string }
  try {
    outcome = await params.executeVerifiedDestroy()
  } catch {
    outcome = { outcome: 'recovery_required', errorMessage: 'Cleanup outcome uncertain; identity reserved.' }
  }

  const { data: compRaw, error: compErr } = await params.serviceClient.rpc(
    'complete_retired_asset_cleanup_op',
    {
      p_project_id: params.projectId,
      p_operation_id: params.operationId,
      p_admin_user_id: params.adminUserId,
      p_outcome: outcome.outcome,
      p_evidence:
        outcome.outcome === 'completed'
          ? { verified: true, assetId: outcome.assetId, checkedVariants: outcome.checkedVariants }
          : {},
      p_error_message: 'errorMessage' in outcome ? outcome.errorMessage : '',
    }
  )
  if (compErr) return { ok: false, status: 'completion_fenced', error: compErr.message }
  const comp = (compRaw && typeof compRaw === 'object' ? compRaw : {}) as Record<string, unknown>
  return { ok: comp.ok === true, status: String(comp.status || 'recovery_required'), data: comp }
}

// I5 (SEC-10/11): Internal (non-routed) publication/unpublication recovery helper.
// Intentionally NOT exposed over HTTP while reconcile_project returns 503.
export async function recoverPublicationOpInternal(params: {
  serviceClient: RegistrationRecoveryRpcClient
  projectId: string
  operationId: string
  adminUserId: string
  verifyPublicationState: (expected: {
    targetStatus: 'Draft' | 'Published'
    targetGeneration: number
    mutationAuthorizedAt: string
    mediaSnapshot: Array<Record<string, unknown>>
  }) => Promise<
    | { outcome: 'fully_published'; publicationStatus: 'Published'; newGeneration: number; checkedAssets: string[]; coverImage?: Record<string, unknown> | null }
    | { outcome: 'fully_unpublished'; publicationStatus: 'Draft'; newGeneration: number; checkedAssets: string[]; coverImage?: Record<string, unknown> | null }
    | { outcome: 'partial_transition' | 'missing_asset' | 'identity_mismatch' | 'uncertain'; errorMessage: string }
  >
}): Promise<{ ok: boolean; status: string; data?: Record<string, unknown>; error?: string }> {
  const { data: acqRaw, error: acqErr } = await params.serviceClient.rpc(
    'acquire_project_publication_recovery_op',
    {
      p_project_id: params.projectId,
      p_operation_id: params.operationId,
      p_admin_user_id: params.adminUserId,
      p_ttl_seconds: 90,
    }
  )
  if (acqErr) return { ok: false, status: 'acquire_failed', error: acqErr.message }
  const acq = (acqRaw && typeof acqRaw === 'object' ? acqRaw : {}) as Record<string, unknown>
  if (acq.alreadyCompleted === true) return { ok: true, status: String(acq.recoveryOutcome || 'completed'), data: acq }
  if (acq.acquired !== true || typeof acq.recoveryOperationId !== 'string') {
    return { ok: false, status: String(acq.reason || 'conflict'), data: acq }
  }

  let check:
    | { outcome: 'fully_published'; publicationStatus: 'Published'; newGeneration: number; checkedAssets: string[]; coverImage?: Record<string, unknown> | null }
    | { outcome: 'fully_unpublished'; publicationStatus: 'Draft'; newGeneration: number; checkedAssets: string[]; coverImage?: Record<string, unknown> | null }
    | { outcome: 'partial_transition' | 'missing_asset' | 'identity_mismatch' | 'uncertain'; errorMessage: string }
  try {
    check = await params.verifyPublicationState({
      targetStatus: acq.targetStatus === 'Published' ? 'Published' : 'Draft',
      targetGeneration: Number(acq.targetGeneration || 0),
      mutationAuthorizedAt: String(acq.mutationAuthorizedAt || ''),
      mediaSnapshot: Array.isArray(acq.mediaSnapshot) ? (acq.mediaSnapshot as Array<Record<string, unknown>>) : [],
    })
  } catch {
    check = { outcome: 'uncertain', errorMessage: 'Publication state verification failed; recovery lock retained.' }
  }

  const { data: compRaw, error: compErr } = await params.serviceClient.rpc(
    'complete_project_publication_recovery_op',
    {
      p_project_id: params.projectId,
      p_operation_id: params.operationId,
      p_recovery_operation_id: acq.recoveryOperationId,
      p_admin_user_id: params.adminUserId,
      p_outcome: check.outcome,
      p_publication_status:
        check.outcome === 'fully_published' || check.outcome === 'fully_unpublished'
          ? check.publicationStatus
          : null,
      p_new_generation:
        check.outcome === 'fully_published' || check.outcome === 'fully_unpublished'
          ? check.newGeneration
          : null,
      p_cover_image:
        check.outcome === 'fully_published' || check.outcome === 'fully_unpublished'
          ? (check.coverImage ?? null)
          : null,
      p_evidence:
        check.outcome === 'fully_published' || check.outcome === 'fully_unpublished'
          ? { allAssetsVerified: true, checkedAssets: check.checkedAssets }
          : {},
      p_error_message: 'errorMessage' in check ? check.errorMessage : '',
    }
  )
  if (compErr) return { ok: false, status: 'completion_fenced', error: compErr.message }
  const comp = (compRaw && typeof compRaw === 'object' ? compRaw : {}) as Record<string, unknown>
  return { ok: comp.ok === true, status: String(comp.outcome || comp.projectState || 'recovery_required'), data: comp }
}
