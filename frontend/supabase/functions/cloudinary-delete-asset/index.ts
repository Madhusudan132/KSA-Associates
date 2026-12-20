import {
  UUID_REGEX,
  assertOperationLeaseWithMargin,
  checkMutationMaintenanceGate,
  cloudinaryAdminRequest,
  cloudinarySignedUploadCall,
  getCloudinaryEnv,
  handleCors,
  isOwnedProjectPublicId,
  jsonResponse,
  requireActiveAdmin,
  sanitizeDbError,
  sweepAndVerifyProjectBuckets,
  type CloudinaryEnv,
} from '../_shared/cloudinary.ts'

async function destroyCloudinaryAssetWithFallback(
  env: CloudinaryEnv,
  publicId: string,
  resourceType: 'image' | 'video',
  primaryType: 'authenticated' | 'upload'
): Promise<{ ok: boolean; status: number; result: string }> {
  const tryTypes: Array<'authenticated' | 'upload'> =
    primaryType === 'authenticated' ? ['authenticated', 'upload'] : ['upload', 'authenticated']

  for (const dtype of tryTypes) {
    const res = await cloudinarySignedUploadCall(env, resourceType, 'destroy', {
      public_id: publicId,
      type: dtype,
      invalidate: true,
    })
    const resultStr = String(res.data.result || '')
    if (res.ok && (resultStr === 'ok' || resultStr === 'not found')) {
      if (resultStr === 'ok') {
        return { ok: true, status: res.status, result: 'ok' }
      }
      // If `not found` in first bucket, confirm whether it exists in the alternate bucket
      const altCheck = await cloudinaryAdminRequest(
        env,
        `/resources/${resourceType}/${dtype === 'authenticated' ? 'upload' : 'authenticated'}/${encodeURIComponent(publicId)}`
      )
      if (!altCheck.ok && altCheck.status === 404) {
        return { ok: true, status: 200, result: 'not_found' }
      }
    }
  }

  return { ok: false, status: 502, result: 'destroy_failed' }
}

Deno.serve(async (req: Request) => {
  const cors = handleCors(req)
  if (cors) return cors

  const { auth, errorResponse } = await requireActiveAdmin(req)
  if (errorResponse || !auth) return errorResponse!

  const maint = checkMutationMaintenanceGate()
  if (maint) return maint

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

  const action = typeof body.action === 'string' ? body.action.trim() : 'delete_media'
  const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : ''

  if (!UUID_REGEX.test(projectId)) {
    return jsonResponse({ error: 'Valid project UUID is required.' }, 400)
  }

  // --------------------------------------------------------------------------
  // Action 1: delete_media
  // --------------------------------------------------------------------------
  if (action === 'delete_media') {
    if (!auth.serviceClient) {
      return jsonResponse(
        { error: 'Trusted backend service client is required for media deletion.' },
        500
      )
    }

    const { data: projectRow, error: projErr } = await auth.userClient
      .from('projects')
      .select(
        'id, slug, title, publication_status, cover_image, active_publication_op_id, active_publication_state, active_publication_expires_at'
      )
      .eq('id', projectId)
      .maybeSingle()

    if (projErr) {
      return jsonResponse(sanitizeDbError(projErr, 'Unable to query target project record.'), 502)
    }

    if (!projectRow) {
      return jsonResponse({ error: 'Target project record was not found.' }, 404)
    }

    const activeLockHeld =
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
            'Project deletion or recovery lock is active; run deletion retry or storage reconciliation before deleting individual media.',
        },
        409
      )
    }

    if (activeLockHeld) {
      return jsonResponse(
        {
          ok: false,
          conflict: true,
          error:
            'A publication visibility transition is currently in progress. Wait for completion before deleting assets.',
        },
        409
      )
    }
    const mediaId = typeof body.mediaId === 'string' ? body.mediaId.trim() : ''
    if (!UUID_REGEX.test(mediaId)) {
      return jsonResponse({ error: 'Valid media UUID is required.' }, 400)
    }

    const { data: mediaRow, error: mediaErr } = await auth.userClient
      .from('project_media')
      .select(
        'id, project_id, type, cloudinary_public_id, draft_cloudinary_public_id, retired_public_ids, cloudinary_resource_type, cloudinary_delivery_type'
      )
      .eq('id', mediaId)
      .eq('project_id', projectId)
      .maybeSingle()

    if (mediaErr) {
      return jsonResponse(sanitizeDbError(mediaErr, 'Unable to query media record.'), 502)
    }

    if (!mediaRow) {
      return jsonResponse({ error: 'Media record was not found for this project.' }, 404)
    }

    if (mediaRow.cloudinary_public_id) {
      if (!isOwnedProjectPublicId(mediaRow.cloudinary_public_id, projectId)) {
        return jsonResponse({ error: 'Media asset path is outside project scope.' }, 400)
      }

      const rtype: 'image' | 'video' =
        mediaRow.cloudinary_resource_type === 'video' || mediaRow.type === 'Video'
          ? 'video'
          : 'image'
      const dtype: 'authenticated' | 'upload' =
        mediaRow.cloudinary_delivery_type === 'upload' ? 'upload' : 'authenticated'

      const destroyRes = await destroyCloudinaryAssetWithFallback(
        env,
        mediaRow.cloudinary_public_id,
        rtype,
        dtype
      )
      if (!destroyRes.ok) {
        return jsonResponse(
          { error: 'Unable to delete asset from Cloudinary. Database record preserved.' },
          502
        )
      }

      const extraIds = new Set<string>()
      if (
        typeof mediaRow.draft_cloudinary_public_id === 'string' &&
        mediaRow.draft_cloudinary_public_id &&
        mediaRow.draft_cloudinary_public_id !== mediaRow.cloudinary_public_id
      ) {
        extraIds.add(mediaRow.draft_cloudinary_public_id)
      }
      if (Array.isArray(mediaRow.retired_public_ids)) {
        for (const ret of mediaRow.retired_public_ids) {
          if (typeof ret === 'string' && ret && ret !== mediaRow.cloudinary_public_id) {
            extraIds.add(ret)
          }
        }
      }
      for (const extraPid of extraIds) {
        if (!isOwnedProjectPublicId(extraPid, projectId)) continue
        await destroyCloudinaryAssetWithFallback(env, extraPid, rtype, 'upload').catch(() => {})
      }
    }

    const coverObj =
      projectRow.cover_image && typeof projectRow.cover_image === 'object'
        ? (projectRow.cover_image as Record<string, unknown>)
        : {}
    const shouldClearCover =
      coverObj.source_media_id === mediaId ||
      (mediaRow.cloudinary_public_id &&
        coverObj.cloudinary_public_id === mediaRow.cloudinary_public_id)

    if (shouldClearCover) {
      await auth.userClient.rpc('set_project_cover_media', {
        p_project_id: projectId,
        p_media_id: null,
      })
    }

    const { error: delErr } = await auth.serviceClient
      .from('project_media')
      .delete()
      .eq('id', mediaId)
      .eq('project_id', projectId)

    if (delErr) {
      return jsonResponse(sanitizeDbError(delErr, 'Unable to remove database media row.'), 502)
    }

    return jsonResponse({
      deleted: true,
      mediaId,
      coverCleared: Boolean(shouldClearCover),
    })
  }

  // --------------------------------------------------------------------------
  // Action 2: delete_project (Exclusive DB Deletion Authority + Fenced 4-Bucket Sweep)
  // --------------------------------------------------------------------------
  if (action === 'delete_project') {
    const operationId =
      typeof body.operationId === 'string' && UUID_REGEX.test(body.operationId.trim())
        ? body.operationId.trim()
        : crypto.randomUUID()

    const { data: acqRaw, error: acqErr } = await auth.userClient.rpc(
      'acquire_project_deletion_op',
      {
        p_project_id: projectId,
        p_operation_id: operationId,
        p_ttl_seconds: 90,
      }
    )

    if (acqErr) {
      if (acqErr.code === '42883' || acqErr.code === 'PGRST202') {
        return jsonResponse(
          {
            ok: false,
            error:
              'Database migration 006_lease_clock_and_deletion_authority.sql must be applied before exclusive project deletion.',
          },
          500
        )
      }
      const errStatus =
        acqErr.code === 'P0002'
          ? 404
          : acqErr.code === '42501'
            ? 403
            : acqErr.code === '23503' || acqErr.code === '40001'
              ? 409
              : 502
      return jsonResponse(
        sanitizeDbError(acqErr, acqErr.message || 'Unable to acquire exclusive project deletion authority.'),
        errStatus
      )
    }

    const acq = (acqRaw && typeof acqRaw === 'object' ? acqRaw : {}) as Record<string, unknown>

    if (acq.alreadyDeleted === true) {
      return jsonResponse({
        deleted: true,
        alreadyDeleted: true,
        id: projectId,
        tombstoneStatus: acq.tombstoneStatus ?? null,
        maxSignatureExpiresAt: acq.maxSignatureExpiresAt ?? null,
      })
    }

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
          error: 'Previous deletion operation expired before completion. Retry with a fresh request.',
        },
        409
      )
    }

    if (acq.conflict === true || acq.acquired !== true) {
      return jsonResponse(
        {
          ok: false,
          conflict: true,
          reason: acq.reason ?? 'concurrent_operation_active',
          operationId,
          activeOpId: acq.activeOpId ?? null,
          activeTargetStatus: acq.activeTargetStatus ?? null,
          lockExpiresAt: acq.lockExpiresAt ?? null,
          error:
            acq.reason === 'project_deletion_active' || acq.reason === 'deletion_already_in_progress'
              ? 'Another deletion operation is currently active for this project.'
              : 'Another publication or deletion operation is currently active for this project. Wait before deleting.',
        },
        409
      )
    }

    const mediaRows = Array.isArray(acq.media) ? (acq.media as Array<Record<string, unknown>>) : []
    const coverObj =
      acq.coverImage && typeof acq.coverImage === 'object'
        ? (acq.coverImage as Record<string, unknown>)
        : {}

    const failedDeletes: string[] = []
    const deletedPublicIds: string[] = []

    const ensureLeaseOrFence = async (): Promise<Response | null> => {
      const lease = await assertOperationLeaseWithMargin(auth.userClient, projectId, operationId)
      if (!lease.held) {
        return jsonResponse(
          {
            ok: false,
            conflict: true,
            fenced: true,
            fencedBeforeExternalMutation: true,
            operationId,
            error: lease.error || 'Deletion authority expired or was displaced before external mutation.',
          },
          409
        )
      }
      return null
    }

    for (const row of mediaRows) {
      const pid = typeof row.cloudinary_public_id === 'string' ? row.cloudinary_public_id : ''
      const rtype: 'image' | 'video' =
        row.cloudinary_resource_type === 'video' || row.type === 'Video' ? 'video' : 'image'
      const dtype: 'authenticated' | 'upload' =
        row.cloudinary_delivery_type === 'upload' ? 'upload' : 'authenticated'

      if (pid && isOwnedProjectPublicId(pid, projectId)) {
        const fenceResp = await ensureLeaseOrFence()
        if (fenceResp) return fenceResp

        const destroyRes = await destroyCloudinaryAssetWithFallback(env, pid, rtype, dtype)
        if (!destroyRes.ok) {
          failedDeletes.push(pid)
        } else {
          deletedPublicIds.push(pid)
        }
      }

      const secondaryIds = new Set<string>()
      if (typeof row.draft_cloudinary_public_id === 'string' && row.draft_cloudinary_public_id && row.draft_cloudinary_public_id !== pid) {
        secondaryIds.add(row.draft_cloudinary_public_id)
      }
      if (Array.isArray(row.retired_public_ids)) {
        for (const rpid of row.retired_public_ids) {
          if (typeof rpid === 'string' && rpid && rpid !== pid) secondaryIds.add(rpid)
        }
      }
      for (const secPid of secondaryIds) {
        if (!isOwnedProjectPublicId(secPid, projectId)) continue
        const fenceResp = await ensureLeaseOrFence()
        if (fenceResp) return fenceResp
        await destroyCloudinaryAssetWithFallback(env, secPid, rtype, 'upload').catch(() => {})
      }
    }

    if (
      typeof coverObj.cloudinary_public_id === 'string' &&
      coverObj.cloudinary_public_id &&
      !deletedPublicIds.includes(coverObj.cloudinary_public_id) &&
      isOwnedProjectPublicId(coverObj.cloudinary_public_id, projectId)
    ) {
      const fenceResp = await ensureLeaseOrFence()
      if (fenceResp) return fenceResp

      const rtype: 'image' | 'video' =
        coverObj.cloudinary_resource_type === 'video' ? 'video' : 'image'
      const dtype: 'authenticated' | 'upload' =
        coverObj.cloudinary_delivery_type === 'upload' ? 'upload' : 'authenticated'
      const destroyCover = await destroyCloudinaryAssetWithFallback(
        env,
        coverObj.cloudinary_public_id,
        rtype,
        dtype
      )
      if (!destroyCover.ok) {
        failedDeletes.push(coverObj.cloudinary_public_id)
      } else {
        deletedPublicIds.push(coverObj.cloudinary_public_id)
      }
    }

    // Paginated 4-bucket orphan sweep + fresh complete post-delete 4-bucket inventory verification
    const sweepRes = await sweepAndVerifyProjectBuckets(env, projectId, {
      performDestroy: true,
      ensureLeaseFn: ensureLeaseOrFence,
      deadlineMs: Date.now() + 40000,
    })

    if (sweepRes.fencedResponse) {
      return sweepRes.fencedResponse
    }

    const combinedFailed = Array.from(new Set([...failedDeletes, ...sweepRes.failedPublicIds]))
    const remainingCloudinaryAssets = sweepRes.remainingAssets

    if (!sweepRes.ok || combinedFailed.length > 0 || remainingCloudinaryAssets > 0) {
      const { error: relErr } = await auth.userClient.rpc('release_project_deletion_op', {
        p_project_id: projectId,
        p_operation_id: operationId,
        p_final_status: 'failed',
        p_error_message: `Cloudinary sweep/inventory incomplete (failed=${combinedFailed.length}, remaining=${remainingCloudinaryAssets}, errors=${sweepRes.errors.join(',')}).`,
      })
      if (relErr?.code === '40001') {
        return jsonResponse(
          {
            ok: false,
            conflict: true,
            fenced: true,
            operationId,
            error: 'Deletion worker was fenced before recording failure state.',
          },
          409
        )
      }
      return jsonResponse(
        {
          error: 'Failed to verify zero remaining Cloudinary assets; project preserved in deletion_failed state for retry.',
          operationId,
          failedPublicIds: combinedFailed,
          remainingCloudinaryAssets,
          errors: sweepRes.errors,
        },
        502
      )
    }

    const finalFence = await ensureLeaseOrFence()
    if (finalFence) return finalFence

    if (!auth.serviceClient) {
      return jsonResponse(
        { error: 'Trusted backend service client is required to finalize project deletion.' },
        500
      )
    }

    const deleteSummary = {
      deletedAssetsCount: deletedPublicIds.length + sweepRes.destroyedCount,
      sweptOrphansCount: sweepRes.destroyedCount,
      postDeleteInventoryVerifiedZero: true,
      remainingCloudinaryAssets: 0,
    }

    const { data: compData, error: compErr } = await auth.serviceClient.rpc(
      'complete_project_deletion_op',
      {
        p_project_id: projectId,
        p_operation_id: operationId,
        p_delete_summary: deleteSummary,
        p_admin_user_id: auth.user.id,
      }
    )

    if (compErr || compData?.deleted !== true) {
      const isFenced = compErr?.code === '40001'
      return jsonResponse(
        {
          ok: false,
          conflict: isFenced,
          fenced: isFenced,
          error: compErr?.message || 'Atomic draft project deletion completion failed.',
        },
        isFenced ? 409 : compErr?.code === '23503' ? 409 : 500
      )
    }

    const outstandingUploadSignatures = Number(
      compData?.outstandingAuthCount ?? acq.outstandingAuthCount ?? 0
    )

    return jsonResponse({
      deleted: true,
      id: projectId,
      operationId,
      deletedAssetsCount: deletedPublicIds.length + sweepRes.destroyedCount,
      sweptOrphansCount: sweepRes.destroyedCount,
      remainingCloudinaryAssets: 0,
      postDeleteCloudinaryInventoryZero: true,
      tombstoneRecorded: Boolean(compData?.tombstoneRecorded),
      trackedOpenSignatureCount: outstandingUploadSignatures,
      outstandingUploadSignatures,
      maxSignatureExpiresAt: compData?.maxSignatureExpiresAt ?? acq.maxSignatureExpiresAt ?? null,
      settlementAfterAt: compData?.settlementAfterAt ?? null,
      settlementPending: Boolean(compData?.tombstoneRecorded),
      lateUploadCleanupPending: outstandingUploadSignatures > 0,
    })
  }

  return jsonResponse({ error: 'Unsupported delete action.' }, 400)
})
