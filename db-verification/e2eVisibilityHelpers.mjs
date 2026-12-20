import fs from 'node:fs'
import path from 'node:path'
import {
  extractAndValidatePublicProjectMedia,
  normalizeVisibilitySyncResponse,
  validateHttpUrl,
} from '../frontend/src/lib/visibilitySyncContract.js'

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function callEdgeWithTimeout(
  fetchImpl,
  baseUrl,
  clientKey,
  accessToken,
  fnName,
  payload,
  { timeoutMs = 70000 } = {}
) {
  const headers = { apikey: clientKey, 'Content-Type': 'application/json' }
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const res = await fetchImpl(`${baseUrl}/functions/v1/${fnName}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
    const data = await res.json().catch(() => ({}))
    return {
      status: res.status,
      ok: res.ok,
      timedOut: false,
      transportError: '',
      data,
    }
  } catch (err) {
    const timedOut = err?.name === 'AbortError'
    return {
      status: timedOut ? 504 : 0,
      ok: false,
      timedOut,
      transportError: timedOut
        ? `Edge Function ${fnName} timed out after ${timeoutMs} ms.`
        : err?.message || `Network failure invoking ${fnName}.`,
      data: {},
    }
  } finally {
    clearTimeout(timer)
  }
}

export async function safeFetchValidatedUrl(fetchImpl, rawUrl, label, options = {}) {
  const check = validateHttpUrl(rawUrl, label)
  if (!check.valid) {
    return {
      label,
      skippedFetch: true,
      ok: false,
      status: null,
      reason: check.reason,
      error: check.error,
      url: '',
      xCache: null,
      cfCache: null,
      age: null,
    }
  }

  try {
    const res = await fetchImpl(check.url, options)
    return {
      label,
      skippedFetch: false,
      ok: Boolean(res.ok),
      status: Number(res.status) || 0,
      reason: res.ok ? null : `http_${res.status}`,
      error: res.ok ? '' : `HTTP ${res.status}`,
      url: check.url,
      xCache: res.headers?.get?.('x-cache') ?? null,
      cfCache: res.headers?.get?.('cf-cache-status') ?? null,
      age: res.headers?.get?.('age') ?? null,
    }
  } catch (err) {
    return {
      label,
      skippedFetch: false,
      ok: false,
      status: null,
      reason: 'network_error',
      error: err?.message || 'Fetch network error',
      url: check.url,
      xCache: null,
      cfCache: null,
      age: null,
    }
  }
}

export async function executePublishWithContract({
  callEdge,
  fetchAnonProject,
  fetchUrl,
  projectId,
  testSlug,
  mediaIds,
  maxSyncWaitMs = 55000,
  popWaitMs = 20000,
  sleepFn = defaultSleep,
}) {
  const start = Date.now()
  let syncAttempts = 0
  let contract = null

  while (true) {
    syncAttempts += 1
    const raw = await callEdge('cloudinary-verify-asset', {
      action: 'sync_visibility',
      projectId,
      targetStatus: 'Published',
    })
    contract = normalizeVisibilitySyncResponse({
      httpStatus: raw.status,
      httpOk: raw.ok,
      data: raw.data,
      targetStatus: 'Published',
      timedOut: Boolean(raw.timedOut),
      transportError: raw.transportError || '',
    })

    if (contract.isPublished) {
      break
    }
    if (contract.outcome !== 'pending' || !contract.retryable || Date.now() - start >= maxSyncWaitMs) {
      break
    }
    await sleepFn(4000)
  }

  if (!contract?.isPublished) {
    const pendingInfo =
      contract?.pendingDetails?.length > 0
        ? `pending=[${contract.pendingDetails.map((d) => `${d.label}:${d.status}(xc=${d.xCache || '-'},age=${d.age || '-'})`).join(',')}]`
        : ''
    return {
      passed: false,
      urls: [],
      contract,
      mediaCheck: null,
      probes: [],
      syncAttempts,
      popAttempts: 0,
      elapsedMs: Date.now() - start,
      detail: `outcome=${contract?.outcome}, http=${contract?.httpStatus}, appOk=${contract?.appOk}, dbTargetStatus=${contract?.publicationStatus}, visibilityState=${contract?.mediaVisibilityState}, assetsLockedToDraft=${contract?.assetsLockedToDraft}, syncAttempts=${syncAttempts}, elapsedMs=${Date.now() - start}${pendingInfo ? `, ${pendingInfo}` : ''}, err=${contract?.error || 'none'}`,
    }
  }

  // Only inspect anonymous public gallery AFTER Edge Function verified Published status + origin/CDN readiness
  const anonProj = await fetchAnonProject(testSlug)
  const mediaCheck = extractAndValidatePublicProjectMedia(anonProj, mediaIds)
  if (!mediaCheck.valid) {
    return {
      passed: false,
      urls: [],
      contract,
      mediaCheck,
      probes: [],
      syncAttempts,
      popAttempts: 0,
      elapsedMs: Date.now() - start,
      detail: `anonProjectVisible=${!mediaCheck.missingProject}, anonStatus=${mediaCheck.projectStatus ?? 'missing'}, missingFields=[${mediaCheck.missingFields.join(',')}], invalidUrls=[${mediaCheck.invalidUrls.map((x) => x.label).join(',')}], err=${mediaCheck.error}`,
    }
  }

  const popStart = Date.now()
  let popAttempts = 0
  let latestProbes = []
  while (true) {
    popAttempts += 1
    latestProbes = await Promise.all(
      mediaCheck.urls.map((item) => safeFetchValidatedUrl(fetchUrl, item.url, item.label))
    )
    if (latestProbes.every((p) => p.ok) || Date.now() - popStart >= popWaitMs) {
      break
    }
    await sleepFn(3000)
  }

  const passed = latestProbes.every((p) => p.ok)
  return {
    passed,
    urls: mediaCheck.urls,
    contract,
    mediaCheck,
    probes: latestProbes,
    syncAttempts,
    popAttempts,
    elapsedMs: Date.now() - start,
    detail: `outcome=${contract.outcome}, status=${mediaCheck.projectStatus}, visibility=${contract.mediaVisibilityState}, syncAttempts=${syncAttempts}, popAttempts=${popAttempts}, elapsedMs=${Date.now() - start}, ${latestProbes.map((p) => `${p.label}=${p.status ?? p.reason}`).join(', ')}`,
  }
}

export async function executeUnpublishWithContract({
  callEdge,
  fetchAnonProjectList,
  fetchUrl,
  projectId,
  testSlug,
  prevUrls,
  maxRetryMs = 60000,
  retryIntervalMs = 5000,
  expectedAssetCount = 3,
  sleepFn = defaultSleep,
  onWaitLog = null,
}) {
  const validPrevUrls = []
  const invalidInputs = []
  for (const item of Array.isArray(prevUrls) ? prevUrls : []) {
    const check = validateHttpUrl(item?.url, item?.label || 'unknown')
    if (check.valid) {
      validPrevUrls.push({ label: item.label || 'asset', url: check.url })
    } else {
      invalidInputs.push(`${item?.label || 'unknown'}:${check.reason}`)
    }
  }

  if (validPrevUrls.length === 0) {
    return {
      passed: false,
      contract: null,
      detail: `Skipped CDN lockdown probe: no valid public URLs supplied (${invalidInputs.join(', ') || 'empty list'}).`,
    }
  }

  const raw = await callEdge('cloudinary-verify-asset', {
    action: 'sync_visibility',
    projectId,
    targetStatus: 'Draft',
  })
  const contract = normalizeVisibilitySyncResponse({
    httpStatus: raw.status,
    httpOk: raw.ok,
    data: raw.data,
    targetStatus: 'Draft',
    timedOut: Boolean(raw.timedOut),
    transportError: raw.transportError || '',
  })

  const anonRows = await fetchAnonProjectList(testSlug)
  const originAllAuthenticated =
    contract.originVerified &&
    Array.isArray(contract.verifiedAssets) &&
    contract.verifiedAssets.length === expectedAssetCount &&
    contract.verifiedAssets.every(
      (a) => a.originDeliveryType === 'authenticated' && a.publicOriginRemoved === true
    )

  const startedAt = Date.now()
  let latestChecks = []
  let attempt = 0

  while (true) {
    attempt += 1
    latestChecks = await Promise.all(
      validPrevUrls.map(async (item) => {
        const probe = await safeFetchValidatedUrl(fetchUrl, item.url, item.label)
        return {
          ...probe,
          locked: !probe.skippedFetch && probe.status !== null && (probe.status === 401 || probe.status === 404 || !probe.ok),
        }
      })
    )
    const allLocked = latestChecks.every((c) => c.locked)
    const elapsed = Date.now() - startedAt
    if (allLocked || elapsed >= maxRetryMs) {
      break
    }
    if (typeof onWaitLog === 'function') {
      const pendingList = latestChecks
        .filter((c) => !c.locked)
        .map((c) => `${c.label}:${c.status ?? c.reason}(xCache=${c.xCache || '-'},cf=${c.cfCache || '-'},age=${c.age || '-'})`)
      onWaitLog(`Waiting for async CDN purge (attempt ${attempt}, ${Math.round(elapsed / 1000)}s): ${pendingList.join(', ')}`)
    }
    await sleepFn(retryIntervalMs)
  }

  const cdnDetail = latestChecks
    .map((c) => `${c.label}=${c.status ?? c.reason}[xc=${c.xCache || '-'},cf=${c.cfCache || '-'},age=${c.age || '-'}]`)
    .join(' ')

  return {
    passed:
      contract.isUnpublished &&
      Array.isArray(anonRows) &&
      anonRows.length === 0 &&
      originAllAuthenticated &&
      invalidInputs.length === 0 &&
      latestChecks.every((c) => c.locked),
    contract,
    detail: `outcome=${contract.outcome}, anonAfterUnpub=${anonRows?.length}, originAuth=${originAllAuthenticated}, attempts=${attempt}, elapsedMs=${Date.now() - startedAt}, ${cdnDetail}`,
  }
}

function writeRecoveryManifestAtomically(manifestDir, manifest) {
  try {
    if (!manifestDir || !manifest?.projectId) return null
    fs.mkdirSync(manifestDir, { recursive: true })
    const shortId = String(manifest.projectId).replace(/[^a-zA-Z0-9-]/g, '').slice(0, 8) || 'temp'
    const finalPath = path.join(manifestDir, `recovery_manifest_${shortId}.json`)
    const tmpPath = `${finalPath}.tmp`
    fs.writeFileSync(tmpPath, JSON.stringify(manifest, null, 2), 'utf8')
    fs.renameSync(tmpPath, finalPath)
    return finalPath
  } catch {
    return null
  }
}

export async function inspectAndCleanupVerifiedTempProject({
  supabase,
  callEdge,
  projectId,
  requiredSlugPrefix = 'tmp-phase12-e2e-',
  waitForActiveLockMs = 20000,
  manifestDir = 'D:/KSA-Associates/db-verification',
  sleepFn = defaultSleep,
}) {
  const report = {
    projectId,
    existedBeforeCleanup: false,
    slug: null,
    skippedNonTest: false,
    refusedActiveLock: false,
    recoveredStaleLock: false,
    preCleanupMediaCount: 0,
    preCleanupOpsCount: 0,
    preCleanupCloudinaryAssets: 0,
    preCleanupOrphanCount: 0,
    activeOpId: null,
    activeOpExpiresAt: null,
    deleted: false,
    cleanupVerified: false,
    remainingDbProjects: null,
    remainingDbMedia: null,
    remainingDbOps: null,
    remainingCloudinaryAssets: null,
    remainingCloudinaryOrphans: null,
    recoveryManifestPath: null,
    error: '',
  }

  if (!projectId) return report

  const { data: projRow, error: projErr } = await supabase
    .from('projects')
    .select(
      'id, slug, publication_status, publication_generation, active_publication_op_id, active_publication_state, active_publication_expires_at'
    )
    .eq('id', projectId)
    .maybeSingle()

  if (projErr) {
    report.error = `DB inspect error: ${projErr.message}`
    report.recoveryManifestPath = writeRecoveryManifestAtomically(manifestDir, {
      ...report,
      requiredAction: 'Inspect DB project record with admin credentials and re-run cleanup.',
    })
    return report
  }

  if (!projRow) {
    const [{ count: orphanMediaCount }, { count: orphanOpsCount }] = await Promise.all([
      supabase.from('project_media').select('id', { count: 'exact', head: true }).eq('project_id', projectId),
      supabase.from('project_publication_ops').select('id', { count: 'exact', head: true }).eq('project_id', projectId),
    ])
    report.remainingDbProjects = 0
    report.remainingDbMedia = orphanMediaCount ?? 0
    report.remainingDbOps = orphanOpsCount ?? 0
    report.remainingCloudinaryAssets = 0
    report.remainingCloudinaryOrphans = 0
    report.cleanupVerified = report.remainingDbMedia === 0 && report.remainingDbOps === 0
    return report
  }

  report.existedBeforeCleanup = true
  report.slug = projRow.slug
  report.activeOpId = projRow.active_publication_op_id || null
  report.activeOpExpiresAt = projRow.active_publication_expires_at || null

  // Strict safety guard: never touch genuine studio projects
  if (!String(projRow.slug || '').startsWith(requiredSlugPrefix)) {
    report.skippedNonTest = true
    report.error = `Safety guard refused cleanup: slug "${projRow.slug}" does not start with "${requiredSlugPrefix}".`
    return report
  }

  const [{ count: mediaBefore }, { count: opsBefore }] = await Promise.all([
    supabase.from('project_media').select('id', { count: 'exact', head: true }).eq('project_id', projectId),
    supabase.from('project_publication_ops').select('id', { count: 'exact', head: true }).eq('project_id', projectId),
  ])
  report.preCleanupMediaCount = mediaBefore ?? 0
  report.preCleanupOpsCount = opsBefore ?? 0

  const preReconcile = await callEdge('cloudinary-verify-asset', {
    action: 'reconcile_project',
    projectId,
    cleanupOrphans: false,
  }).catch(() => ({ ok: false, data: {} }))

  report.preCleanupOrphanCount = Number(preReconcile?.data?.orphanCount) || 0
  report.preCleanupCloudinaryAssets =
    (Number(preReconcile?.data?.trackedCount) || 0) + report.preCleanupOrphanCount

  // Respect active DB locks cleanly: wait boundedly for an active worker or expire window, never blindly null lock!
  let currentRow = projRow
  if (currentRow.active_publication_op_id) {
    const startWait = Date.now()
    while (true) {
      const expiresMs = currentRow.active_publication_expires_at
        ? new Date(currentRow.active_publication_expires_at).getTime()
        : 0
      const nowMs = Date.now()
      if (!currentRow.active_publication_op_id || (expiresMs > 0 && expiresMs <= nowMs)) {
        if (currentRow.active_publication_op_id && expiresMs <= nowMs) {
          report.recoveredStaleLock = true
        }
        break
      }
      if (Date.now() - startWait >= waitForActiveLockMs) {
        report.refusedActiveLock = true
        report.error = `Cleanup refused: active publication lock ${currentRow.active_publication_op_id} is still held until ${currentRow.active_publication_expires_at}.`
        report.remainingDbProjects = 1
        report.remainingDbMedia = report.preCleanupMediaCount
        report.remainingDbOps = report.preCleanupOpsCount
        report.recoveryManifestPath = writeRecoveryManifestAtomically(manifestDir, {
          ...report,
          requiredAction: 'Wait for active lock expiry and run recover_phase12_6_temp.mjs.',
        })
        return report
      }
      await sleepFn(2000)
      const { data: refreshed } = await supabase
        .from('projects')
        .select('id, slug, publication_status, publication_generation, active_publication_op_id, active_publication_state, active_publication_expires_at')
        .eq('id', projectId)
        .maybeSingle()
      if (!refreshed) break
      currentRow = refreshed
    }
  }

  // Always run fenced Draft lockdown if Published OR if a stale lock / public media drift exists
  if (
    currentRow.publication_status !== 'Draft' ||
    currentRow.active_publication_op_id ||
    currentRow.active_publication_state !== 'idle' ||
    report.preCleanupMediaCount > 0
  ) {
    const draftSync = await callEdge('cloudinary-verify-asset', {
      action: 'sync_visibility',
      projectId,
      targetStatus: 'Draft',
    }).catch((err) => ({ ok: false, data: { error: err?.message } }))

    if (draftSync?.status === 409) {
      report.refusedActiveLock = true
      report.error = draftSync.data?.error || 'Cleanup refused: concurrent operation lock remains active.'
      report.remainingDbProjects = 1
      report.remainingDbMedia = report.preCleanupMediaCount
      report.remainingDbOps = report.preCleanupOpsCount
      report.recoveryManifestPath = writeRecoveryManifestAtomically(manifestDir, {
        ...report,
        requiredAction: 'Wait for active lock settlement and run recover_phase12_6_temp.mjs.',
      })
      return report
    }
  }

  // Sweep any unregistered/orphan Cloudinary uploads before atomic project deletion
  await callEdge('cloudinary-verify-asset', {
    action: 'reconcile_project',
    projectId,
    cleanupOrphans: true,
  }).catch(() => {})

  const delRes = await callEdge('cloudinary-delete-asset', {
    action: 'delete_project',
    projectId,
  }).catch((err) => ({ ok: false, status: 0, data: { error: err?.message } }))

  if (delRes?.ok && delRes?.data?.deleted === true) {
    report.deleted = true
    report.remainingCloudinaryAssets = Number(delRes.data?.remainingCloudinaryAssets ?? 0)
  } else {
    const { error: rpcErr } = await supabase.rpc('delete_eligible_draft_project', {
      p_project_id: projectId,
    })
    if (rpcErr) {
      report.error = delRes?.data?.error || rpcErr.message || 'Delete failed'
    } else {
      report.deleted = true
      report.remainingCloudinaryAssets = 0
    }
  }

  const [{ data: afterProj }, { count: afterMediaCount }, { count: afterOpsCount }] =
    await Promise.all([
      supabase.from('projects').select('id').eq('id', projectId),
      supabase.from('project_media').select('id', { count: 'exact', head: true }).eq('project_id', projectId),
      supabase.from('project_publication_ops').select('id', { count: 'exact', head: true }).eq('project_id', projectId),
    ])

  report.remainingDbProjects = Array.isArray(afterProj) ? afterProj.length : null
  report.remainingDbMedia = afterMediaCount ?? null
  report.remainingDbOps = afterOpsCount ?? null
  report.remainingCloudinaryOrphans =
    report.remainingDbProjects === 0 && report.remainingCloudinaryAssets === 0 ? 0 : null
  report.cleanupVerified =
    Boolean(report.deleted) &&
    report.remainingDbProjects === 0 &&
    report.remainingDbMedia === 0 &&
    report.remainingDbOps === 0 &&
    report.remainingCloudinaryAssets === 0

  if (!report.cleanupVerified) {
    report.recoveryManifestPath = writeRecoveryManifestAtomically(manifestDir, {
      ...report,
      requiredAction: 'Inspect leftover temporary project/Cloudinary assets and complete recovery.',
    })
  }
  return report
}

export function makeAcceptanceRecorder() {
  const rows = []
  return {
    has(id) {
      return rows.some((r) => r.id === id)
    },
    record(id, passed, detail) {
      rows.push({
        id,
        status: passed ? 'PASS' : 'FAIL',
        passed: Boolean(passed),
        skipped: false,
        notApplicable: false,
        detail,
      })
      console.log(`[${passed ? 'PASS' : 'FAIL'}] ${id}: ${detail}`)
    },
    skip(id, detail) {
      rows.push({
        id,
        status: 'SKIP',
        passed: false,
        skipped: true,
        notApplicable: false,
        detail,
      })
      console.log(`[SKIP] ${id}: ${detail}`)
    },
    notApplicable(id, detail) {
      rows.push({
        id,
        status: 'NOT_APPLICABLE',
        passed: false,
        skipped: false,
        notApplicable: true,
        detail,
      })
      console.log(`[NOT_APPLICABLE] ${id}: ${detail}`)
    },
    summary() {
      const passed = rows.filter((r) => r.passed).length
      const failed = rows.filter((r) => !r.passed && !r.skipped && !r.notApplicable).length
      const skipped = rows.filter((r) => r.skipped).length
      const notApplicable = rows.filter((r) => r.notApplicable).length
      return { total: rows.length, passed, failed, skipped, notApplicable, rows }
    },
  }
}

export function evaluateMixedConcurrencyRace({
  draftCall,
  publishCall,
  finalProject,
  finalMediaRows = [],
  expectedAssetIdsByMediaId = {},
  opAuditRows = [],
  activeOpsCount = 0,
  orphanCount = 0,
  deliveryVerification = { matchesFinalState: false, detail: 'not_checked' },
}) {
  const draftContract = normalizeVisibilitySyncResponse({
    httpStatus: draftCall?.httpStatus ?? 0,
    httpOk: Boolean(draftCall?.httpOk),
    data: draftCall?.data || {},
    targetStatus: 'Draft',
    timedOut: Boolean(draftCall?.timedOut),
    transportError: draftCall?.transportError || '',
  })
  const pubContract = normalizeVisibilitySyncResponse({
    httpStatus: publishCall?.httpStatus ?? 0,
    httpOk: Boolean(publishCall?.httpOk),
    data: publishCall?.data || {},
    targetStatus: 'Published',
    timedOut: Boolean(publishCall?.timedOut),
    transportError: publishCall?.transportError || '',
  })

  const reasons = []

  if (draftContract.httpOk && !draftContract.isUnpublished) {
    reasons.push(`Draft call returned HTTP ${draftContract.httpStatus} without confirmed unpublish (appOk=${draftContract.appOk}, outcome=${draftContract.outcome}).`)
  }
  if (pubContract.httpOk && !pubContract.isPublished) {
    reasons.push(`Publish call returned HTTP ${pubContract.httpStatus} without confirmed publication (appOk=${pubContract.appOk}, outcome=${pubContract.outcome}).`)
  }

  const statuses = [draftContract.httpStatus, pubContract.httpStatus]
  const oneWonOneConflicted =
    (draftContract.isUnpublished && pubContract.conflict && pubContract.httpStatus === 409) ||
    (pubContract.isPublished && draftContract.conflict && draftContract.httpStatus === 409)

  const bothCompletedCleanly =
    draftContract.httpStatus === 200 &&
    pubContract.httpStatus === 200 &&
    draftContract.isUnpublished &&
    pubContract.isPublished

  let mode = 'invalid'
  if (oneWonOneConflicted) {
    mode = 'conflict_rejected'
  } else if (bothCompletedCleanly) {
    // Verify DB op audit proves 2 distinct safely serialized completed ops with zero overlap
    const draftOpRow = opAuditRows.find((r) => r.id === draftCall?.operationId)
    const pubOpRow = opAuditRows.find((r) => r.id === publishCall?.operationId)
    if (!draftOpRow || !pubOpRow) {
      reasons.push('Both HTTP calls returned 200, but missing operation audit rows in project_publication_ops.')
    } else if (draftOpRow.status !== 'completed' || pubOpRow.status !== 'completed') {
      reasons.push(`Expected both ops status=completed, got draft=${draftOpRow.status}, pub=${pubOpRow.status}.`)
    } else if (draftOpRow.target_status !== 'Draft' || pubOpRow.target_status !== 'Published') {
      reasons.push('Operation audit target_status mismatch.')
    } else {
      // Determine final completed winner cleanly using DB timestamps & generation consistency
      const dUp = new Date(draftOpRow.updated_at || draftOpRow.created_at).getTime()
      const pUp = new Date(pubOpRow.updated_at || pubOpRow.created_at).getTime()
      const lastCompletedStatus = pUp > dUp ? 'Published' : dUp > pUp ? 'Draft' : null
      if (lastCompletedStatus && finalProject?.publication_status !== lastCompletedStatus) {
        reasons.push(
          `Final project publication_status="${finalProject?.publication_status}" contradicts last completed op "${lastCompletedStatus}".`
        )
      }
      mode = pubContract.idempotent ? 'serialized_idempotent_and_transition' : 'serialized_sequential'
    }
  } else {
    reasons.push(
      `Unsupported mixed race outcome: statuses=[${statuses.join(',')}], draft=${draftContract.outcome}, pub=${pubContract.outcome}.`
    )
  }

  if (!finalProject || (finalProject.publication_status !== 'Draft' && finalProject.publication_status !== 'Published')) {
    reasons.push(`Invalid final project status: ${finalProject?.publication_status}.`)
  }
  if (finalProject?.active_publication_op_id !== null) {
    reasons.push(`Unresolved active_publication_op_id remains: ${finalProject?.active_publication_op_id}.`)
  }
  if (activeOpsCount !== 0) {
    reasons.push(`Found ${activeOpsCount} unresolved in_progress operations.`)
  }
  if (orphanCount !== 0) {
    reasons.push(`Found ${orphanCount} orphan Cloudinary assets after mixed race.`)
  }

  const finalStatus = finalProject?.publication_status
  const expectedDeliveryType = finalStatus === 'Published' ? 'upload' : 'authenticated'
  const assetIdsStable =
    Array.isArray(finalMediaRows) &&
    finalMediaRows.length > 0 &&
    finalMediaRows.every((m) => {
      const expAssetId = expectedAssetIdsByMediaId[m.id]
      return (!expAssetId || m.cloudinary_asset_id === expAssetId) && m.cloudinary_delivery_type === expectedDeliveryType &&
        (finalStatus === 'Published'
          ? typeof m.cloudinary_public_id === 'string' && m.cloudinary_public_id.includes('/pub/')
          : typeof m.cloudinary_public_id === 'string' && !m.cloudinary_public_id.includes('/pub/'))
    })

  if (!assetIdsStable) {
    reasons.push(`Media rows failed asset_id/deliveryType/identity invariant for finalStatus=${finalStatus}.`)
  }
  if (!deliveryVerification?.matchesFinalState) {
    reasons.push(`Delivery verification mismatch: ${deliveryVerification?.detail || 'failed'}.`)
  }

  const passed = reasons.length === 0
  return {
    passed,
    mode,
    draftOutcome: draftContract.outcome,
    publishOutcome: pubContract.outcome,
    statuses,
    finalStatus,
    finalGeneration: finalProject?.publication_generation ?? null,
    reasons,
    detail: `mode=${mode}, statuses=[${statuses.join(',')}], draft=${draftContract.outcome}(appOk=${draftContract.appOk}), pub=${pubContract.outcome}(appOk=${pubContract.appOk},idem=${pubContract.idempotent}), finalStatus=${finalStatus}, gen=${finalProject?.publication_generation}, assetIdsStable=${assetIdsStable}, orphans=${orphanCount}, delivery=[${deliveryVerification?.detail}]${reasons.length ? `, failures=[${reasons.join(' | ')}]` : ''}`,
  }
}
