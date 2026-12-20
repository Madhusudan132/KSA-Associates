/**
 * Phase 12.6 — Final Media Security, Concurrency & Published Media Acceptance Script
 *
 * Strictly isolates destructive concurrency/fencing tests (Project A) from
 * Published Project Media CRUD tests (Project B), awaits all async promises,
 * verifies active_publication_op_id === null before concluding concurrency tests,
 * skips dependent tests cleanly on prerequisite failures, and writes a recovery
 * manifest if cleanup ever encounters an unsettled lock or error.
 */

import fs from 'node:fs'
import readline from 'node:readline'
import { createRequire } from 'node:module'
import {
  callEdgeWithTimeout,
  evaluateMixedConcurrencyRace,
  executePublishWithContract,
  executeUnpublishWithContract,
  inspectAndCleanupVerifiedTempProject,
  makeAcceptanceRecorder,
  safeFetchValidatedUrl,
} from './e2eVisibilityHelpers.mjs'

const require = createRequire('D:/KSA-Associates/frontend/package.json')
const { createClient } = require('@supabase/supabase-js')

function loadEnvLocal() {
  const raw = fs.readFileSync('D:/KSA-Associates/frontend/.env.local', 'utf8')
  const vals = {}
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const idx = t.indexOf('=')
    if (idx <= 0) continue
    vals[t.slice(0, idx).trim()] = t.slice(idx + 1).trim().replace(/^["']|["']$/g, '')
  }
  return vals
}

function promptLine(question, hidden = false) {
  return new Promise((resolve) => {
    if (!hidden || !process.stdin.isTTY) {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
      rl.question(question, (ans) => {
        rl.close()
        resolve(ans.trim())
      })
      return
    }
    process.stdout.write(question)
    const stdin = process.stdin
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    let val = ''
    const onData = (ch) => {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        stdin.setRawMode(false)
        stdin.pause()
        stdin.removeListener('data', onData)
        process.stdout.write('\n')
        resolve(val)
      } else if (ch === '\u0003') {
        stdin.setRawMode(false)
        process.exit(130)
      } else if (ch === '\u007f' || ch === '\b') {
        if (val.length > 0) val = val.slice(0, -1)
      } else {
        val += ch
      }
    }
    stdin.on('data', onData)
  })
}

async function uploadBuffer(buf, name, mime, signed) {
  const form = new FormData()
  form.append('file', new Blob([buf], { type: mime }), name)
  form.append('api_key', signed.apiKey)
  form.append('timestamp', String(signed.timestamp))
  form.append('signature', signed.signature)
  form.append('public_id', signed.publicId)
  form.append('type', signed.deliveryType)
  form.append('allowed_formats', signed.allowedFormats)
  if (signed.overwrite !== undefined) {
    form.append('overwrite', String(signed.overwrite))
  }
  const r = await fetch(signed.uploadUrl, { method: 'POST', body: form })
  return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) }
}

async function main() {
  const env = loadEnvLocal()
  const baseUrl = (env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '')
  const clientKey = (env.VITE_SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_ANON_KEY || '').trim()

  const img1Buf = fs.readFileSync('D:/KSA-Associates/frontend/public/images/services/architectural-design.webp')
  const img2Buf = fs.readFileSync('D:/KSA-Associates/frontend/public/images/services/working-drawings.webp')
  const img3Buf = fs.readFileSync('D:/KSA-Associates/frontend/public/images/sectors/residential.webp')
  const vidBuf = fs.readFileSync('D:/Temp/ksa_e2e_clip.mp4')

  const recorder = makeAcceptanceRecorder()
  const adminEmail = await promptLine('Studio Admin Email: ', false)
  const adminPassword = await promptLine('Studio Admin Password (hidden): ', true)
  const nonAdminEmail = await promptLine('Optional Temp Non-Admin Email (press Enter to skip): ', false)
  const nonAdminPassword = nonAdminEmail
    ? await promptLine('Temp Non-Admin Password (hidden): ', true)
    : ''

  const supabase = createClient(baseUrl, clientKey, { auth: { persistSession: false, autoRefreshToken: false } })
  const anonClient = createClient(baseUrl, clientKey, { auth: { persistSession: false, autoRefreshToken: false } })
  const callEdge = (tok, fn, body) => callEdgeWithTimeout(fetch, baseUrl, clientKey, tok, fn, body, { timeoutMs: 70000 })

  const ts = Date.now()
  let concProjectId = null
  let pubMediaProjectId = null
  const concSlug = `tmp-phase12-conc-${ts}`
  const pubCrudSlug = `tmp-phase12-pubcrud-${ts}`
  const PREV_E2E_ID = '13c96b4c-71b1-4cd4-aa15-59a164c174bc'
  const PREV_12_6_ID = '371a35e6-1603-47b9-a574-77cfbc683cc6'
  let fatalError = ''
  let activeToken = ''

  async function uploadAndSave(projectId, buf, name, mime, mediaType, makeCover = false, replaceMediaId = '') {
    const signRes = await callEdge(activeToken, 'cloudinary-sign-upload', {
      projectId,
      mediaType,
      fileName: name,
      mimeType: mime,
      fileSizeBytes: buf.length,
    })
    if (!signRes.ok) throw new Error(`sign failed (${signRes.status}): ${JSON.stringify(signRes.data)}`)
    const up = await uploadBuffer(buf, name, mime, signRes.data)
    if (!up.ok) throw new Error(`cloudinary upload failed (${up.status})`)
    const sav = await callEdge(activeToken, 'cloudinary-verify-asset', {
      action: 'verify_and_save',
      projectId,
      publicId: up.data.public_id,
      draftPublicId: signRes.data.draftPublicId,
      version: up.data.version,
      cloudinarySignature: up.data.signature,
      mediaType,
      makeCover,
      replaceMediaId: replaceMediaId || undefined,
    })
    if (!sav.ok || !sav.data?.media?.id) throw new Error(`verify_and_save failed: ${JSON.stringify(sav.data)}`)
    return sav.data.media
  }

  try {
    const { data: authData, error: authErr } = await supabase.auth.signInWithPassword({
      email: adminEmail,
      password: adminPassword,
    })
    if (authErr || !authData?.session) throw new Error(`Admin sign-in failed: ${authErr?.message}`)
    activeToken = authData.session.access_token

    // 1. Authorized Cleanup Audit for prior temp IDs (13c96b4c & 371a35e6)
    const auditPrev = async (id) => {
      const [{ count: p }, { count: m }, { count: o }] = await Promise.all([
        supabase.from('projects').select('id', { count: 'exact', head: true }).eq('id', id),
        supabase.from('project_media').select('id', { count: 'exact', head: true }).eq('project_id', id),
        supabase.from('project_publication_ops').select('id', { count: 'exact', head: true }).eq('project_id', id),
      ])
      const rec = await callEdge(activeToken, 'cloudinary-verify-asset', {
        action: 'reconcile_project',
        projectId: id,
        cleanupOrphans: false,
      })
      return {
        clean: p === 0 && m === 0 && o === 0 && (rec.status === 404 || (rec.data?.trackedCount === 0 && rec.data?.orphanCount === 0)),
        detail: `projects=${p}, media=${m}, ops=${o}, recStatus=${rec.status}`,
      }
    }
    const audit13c = await auditPrev(PREV_E2E_ID)
    const audit371 = await auditPrev(PREV_12_6_ID)
    recorder.record(
      'AUDIT-01_PREV_TEMP_ZERO_RESIDUE',
      audit13c.clean && audit371.clean,
      `13c96b4c=[${audit13c.detail}], 371a35e6=[${audit371.detail}]`
    )

    // 2. Non-Admin Token Rejection Checks (if provided)
    if (nonAdminEmail && nonAdminPassword) {
      const nonClient = createClient(baseUrl, clientKey, { auth: { persistSession: false, autoRefreshToken: false } })
      const { data: nonData, error: nonErr } = await nonClient.auth.signInWithPassword({
        email: nonAdminEmail,
        password: nonAdminPassword,
      })
      if (nonErr || !nonData?.session) {
        recorder.record('SEC-NONADMIN_REJECT', false, `Non-admin login failed: ${nonErr?.message}`)
      } else {
        const naTok = nonData.session.access_token
        const fakeId = '11111111-1111-4111-8111-111111111111'
        const [e1, e2, e3, e4, e5, e6, r1, r2, qAdmin] = await Promise.all([
          callEdge(naTok, 'cloudinary-sign-upload', { projectId: fakeId, mediaType: 'Image', fileName: 'a.webp', mimeType: 'image/webp', fileSizeBytes: 100 }),
          callEdge(naTok, 'cloudinary-verify-asset', { action: 'verify_and_save', projectId: fakeId }),
          callEdge(naTok, 'cloudinary-delivery-url', { projectId: fakeId }),
          callEdge(naTok, 'cloudinary-verify-asset', { action: 'sync_visibility', projectId: fakeId, targetStatus: 'Published' }),
          callEdge(naTok, 'cloudinary-delete-asset', { action: 'delete_media', projectId: fakeId, mediaId: fakeId }),
          callEdge(naTok, 'cloudinary-verify-asset', { action: 'reconcile_project', projectId: fakeId }),
          nonClient.rpc('acquire_project_publication_op', { p_project_id: fakeId, p_operation_id: fakeId, p_target_status: 'Published' }),
          nonClient.rpc('complete_project_publication_op', { p_project_id: fakeId, p_operation_id: fakeId, p_final_status: 'completed', p_publication_status: 'Draft', p_project_state: 'idle', p_new_generation: 0, p_cover_image: {}, p_media_updates: [], p_result_payload: {}, p_error_message: '', p_admin_user_id: fakeId }),
          nonClient.from('admin_users').select('user_id'),
        ])
        await nonClient.auth.signOut({ scope: 'local' })
        const all403 = [e1, e2, e3, e4, e5, e6].every((r) => r.status === 403)
        const rpcDenied =
          r1.error?.code === '42501' &&
          Boolean(r2.error && (r2.error.code === '42501' || r2.error.code === 'PGRST202'))
        const tableDenied = (qAdmin.data?.length ?? 0) === 0
        recorder.record(
          'SEC-NONADMIN_REJECT',
          all403 && rpcDenied && tableDenied,
          `edges=[${[e1, e2, e3, e4, e5, e6].map((r) => r.status).join(',')}], rpcs=[${r1.error?.code},${r2.error?.code}], adminRows=${qAdmin.data?.length ?? 0}`
        )
      }
    } else {
      recorder.skip('SEC-NONADMIN_REJECT', 'No temp non-admin credentials supplied at prompt.')
    }

    // 3. ISOLATED PROJECT A — Distributed Concurrency, Lease Fencing & Recovery
    const { data: createdA, error: cErrA } = await supabase
      .from('projects')
      .insert({
        slug: concSlug,
        title: 'Phase 12.6 Concurrency Study',
        short_description: 'Isolated project dedicated to concurrency & lease fencing tests.',
        sector: 'Residential',
        project_status: 'Concept',
        publication_status: 'Draft',
        cover_image: {},
      })
      .select('id')
      .single()
    if (cErrA || !createdA?.id) throw new Error(`Create Project A failed: ${cErrA?.message}`)
    concProjectId = createdA.id

    const concImg = await uploadAndSave(concProjectId, img1Buf, 'conc-exterior.webp', 'image/webp', 'Image', true)

    // 3a. Concurrent Publish vs Publish + Duplicate operationId Idempotency
    const opRaceA = crypto.randomUUID()
    const opRaceB = crypto.randomUUID()
    const [settledA, settledB] = await Promise.allSettled([
      callEdge(activeToken, 'cloudinary-verify-asset', {
        action: 'sync_visibility',
        projectId: concProjectId,
        targetStatus: 'Published',
        operationId: opRaceA,
      }),
      callEdge(activeToken, 'cloudinary-verify-asset', {
        action: 'sync_visibility',
        projectId: concProjectId,
        targetStatus: 'Published',
        operationId: opRaceB,
      }),
    ])
    const raceResA = settledA.status === 'fulfilled' ? settledA.value : { status: 0, ok: false, data: {} }
    const raceResB = settledB.status === 'fulfilled' ? settledB.value : { status: 0, ok: false, data: {} }
    const winnerRes = raceResA.status === 200 ? raceResA : raceResB
    const winnerOpId = winnerRes === raceResA ? opRaceA : opRaceB
    const loserRes = raceResA.status === 200 ? raceResB : raceResA

    const replayIdem = await callEdge(activeToken, 'cloudinary-verify-asset', {
      action: 'sync_visibility',
      projectId: concProjectId,
      targetStatus: 'Published',
      operationId: winnerOpId,
    })

    // 3b. Assertion A: Deterministic Controlled Overlapping-Operation Rejection & Fencing
    const { data: preLockProj } = await supabase
      .from('projects')
      .select('publication_status, publication_generation, cover_image, media:project_media(id, cloudinary_asset_id, cloudinary_public_id, cloudinary_delivery_type)')
      .eq('id', concProjectId)
      .single()

    const lockTargetStatus = preLockProj?.publication_status === 'Published' ? 'Published' : 'Draft'
    const opLeaseId = crypto.randomUUID()
    const acqLock = await supabase.rpc('acquire_project_publication_op', {
      p_project_id: concProjectId,
      p_operation_id: opLeaseId,
      p_target_status: lockTargetStatus,
      p_ttl_seconds: 30,
    })

    // Confirm opLeaseId holds a valid, unexpired lease in Postgres BEFORE dispatching competing mutation
    const [{ data: confirmedProj }, { data: confirmedOp }] = await Promise.all([
      supabase
        .from('projects')
        .select('active_publication_op_id, publication_status, publication_generation')
        .eq('id', concProjectId)
        .single(),
      supabase
        .from('project_publication_ops')
        .select('id, status, lock_expires_at')
        .eq('id', opLeaseId)
        .single(),
    ])
    const leaseVerifiedValid =
      acqLock.data?.acquired === true &&
      confirmedProj?.active_publication_op_id === opLeaseId &&
      confirmedOp?.status === 'in_progress' &&
      Boolean(confirmedOp?.lock_expires_at) &&
      new Date(confirmedOp.lock_expires_at).getTime() > Date.now()

    const competingOpId = crypto.randomUUID()
    const [competingSync, editWhileLocked, fencedTest] = await Promise.all([
      callEdge(activeToken, 'cloudinary-verify-asset', {
        action: 'sync_visibility',
        projectId: concProjectId,
        targetStatus: lockTargetStatus === 'Published' ? 'Draft' : 'Published',
        operationId: competingOpId,
      }),
      callEdge(activeToken, 'cloudinary-verify-asset', {
        action: 'verify_and_save',
        projectId: concProjectId,
        publicId: concImg.cloudinary_public_id,
        version: concImg.cloudinary_version,
        cloudinarySignature: 'bad',
        mediaType: 'Image',
      }),
      supabase.rpc('assert_project_publication_op_held', {
        p_project_id: concProjectId,
        p_operation_id: crypto.randomUUID(),
        p_extend_seconds: 0,
      }),
    ])

    // Confirm competing mutation did NOT mutate DB state or media while lease was held
    const { data: duringLeaseProj } = await supabase
      .from('projects')
      .select('publication_status, publication_generation, active_publication_op_id, media:project_media(id, cloudinary_public_id, cloudinary_delivery_type)')
      .eq('id', concProjectId)
      .single()

    const stateUnchangedDuringLease =
      duringLeaseProj?.active_publication_op_id === opLeaseId &&
      duringLeaseProj?.publication_status === preLockProj?.publication_status &&
      duringLeaseProj?.publication_generation === preLockProj?.publication_generation &&
      duringLeaseProj?.media?.[0]?.cloudinary_public_id === preLockProj?.media?.[0]?.cloudinary_public_id

    // SEC-07: Authenticated admin client MUST NOT be able to finalize publication directly
    const { error: directCompleteErr } = await supabase.rpc('complete_project_publication_op', {
      p_project_id: concProjectId,
      p_operation_id: opLeaseId,
      p_final_status: 'completed',
      p_publication_status: lockTargetStatus,
      p_project_state: lockTargetStatus === 'Published' ? 'published' : 'idle',
      p_new_generation: Math.max(1, Number(preLockProj?.publication_generation || 0)),
      p_cover_image: preLockProj?.cover_image || {},
      p_media_updates: [],
      p_result_payload: {},
      p_error_message: '',
      p_admin_user_id: authData.user.id,
    })

    // Safely abort unstarted opLeaseId without changing publication_status, generation, or media
    const { error: releaseErr } = await supabase.rpc('abort_unstarted_project_publication_op', {
      p_project_id: concProjectId,
      p_operation_id: opLeaseId,
      p_reason: 'CONC-01A safe lock abort without external storage mutation.',
    })

    const [{ data: afterLeaseProj }, { count: afterLeaseActiveOps }] = await Promise.all([
      supabase
        .from('projects')
        .select('active_publication_op_id, publication_status, publication_generation, active_publication_state')
        .eq('id', concProjectId)
        .single(),
      supabase
        .from('project_publication_ops')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', concProjectId)
        .eq('status', 'in_progress'),
    ])

    const concAPassed =
      leaseVerifiedValid &&
      competingSync.status === 409 &&
      competingSync.data?.conflict === true &&
      stateUnchangedDuringLease &&
      editWhileLocked.status === 409 &&
      fencedTest.error?.code === '40001' &&
      Boolean(directCompleteErr) &&
      !releaseErr &&
      afterLeaseProj?.active_publication_op_id === null &&
      afterLeaseProj?.publication_status === preLockProj?.publication_status &&
      afterLeaseProj?.publication_generation === preLockProj?.publication_generation &&
      afterLeaseActiveOps === 0 &&
      winnerRes.status === 200 &&
      loserRes.status === 409 &&
      replayIdem.data?.idempotentReplay === true

    recorder.record(
      'CONC-01A_CONTROLLED_OVERLAP_REJECT',
      concAPassed,
      `leaseValid=${leaseVerifiedValid}, competingHTTP=${competingSync.status}, unchanged=${stateUnchangedDuringLease}, editLocked=${editWhileLocked.status}, fenceCode=${fencedTest.error?.code}, pubRace=[${raceResA.status},${raceResB.status}], replay=${replayIdem.data?.idempotentReplay}, activeOpsAfter=${afterLeaseActiveOps}`
    )

    // 3c. Assertion B: Simultaneous Mixed Publish/Unpublish Verification (validates serialization OR conflict)
    const opMixDraft = crypto.randomUUID()
    const opMixPub = crypto.randomUUID()
    const dStart = Date.now()
    const pStart = Date.now()
    const [mixDraftSettle, mixPubSettle] = await Promise.allSettled([
      callEdge(activeToken, 'cloudinary-verify-asset', {
        action: 'sync_visibility',
        projectId: concProjectId,
        targetStatus: 'Draft',
        operationId: opMixDraft,
      }).then((res) => ({ ...res, finishedAt: Date.now() })),
      callEdge(activeToken, 'cloudinary-verify-asset', {
        action: 'sync_visibility',
        projectId: concProjectId,
        targetStatus: 'Published',
        operationId: opMixPub,
      }).then((res) => ({ ...res, finishedAt: Date.now() })),
    ])

    const mixDraftRaw =
      mixDraftSettle.status === 'fulfilled'
        ? mixDraftSettle.value
        : { status: 0, ok: false, data: {}, transportError: mixDraftSettle.reason?.message || 'rejected', finishedAt: Date.now() }
    const mixPubRaw =
      mixPubSettle.status === 'fulfilled'
        ? mixPubSettle.value
        : { status: 0, ok: false, data: {}, transportError: mixPubSettle.reason?.message || 'rejected', finishedAt: Date.now() }

    const [{ data: mixFinalProj }, { data: mixFinalMedia }, { data: mixOpAuditRows }, { count: mixActiveOps }, mixRec] =
      await Promise.all([
        supabase
          .from('projects')
          .select('publication_status, publication_generation, active_publication_op_id, active_publication_state')
          .eq('id', concProjectId)
          .single(),
        supabase
          .from('project_media')
          .select('id, cloudinary_asset_id, cloudinary_public_id, cloudinary_delivery_type, publication_generation, url')
          .eq('project_id', concProjectId),
        supabase
          .from('project_publication_ops')
          .select('id, target_status, status, created_at, updated_at')
          .in('id', [opMixDraft, opMixPub]),
        supabase
          .from('project_publication_ops')
          .select('id', { count: 'exact', head: true })
          .eq('project_id', concProjectId)
          .eq('status', 'in_progress'),
        callEdge(activeToken, 'cloudinary-verify-asset', {
          action: 'reconcile_project',
          projectId: concProjectId,
          cleanupOrphans: false,
        }),
      ])

    let deliveryVerification = { matchesFinalState: false, detail: 'unchecked' }
    if (mixFinalProj?.publication_status === 'Published') {
      const { data: anonPub } = await anonClient
        .from('projects')
        .select('id, publication_status, media:project_media(id, url)')
        .eq('slug', concSlug)
        .maybeSingle()
      const pubUrl = anonPub?.media?.find((x) => x.id === concImg.id)?.url
      const pubProbe = await safeFetchValidatedUrl(fetch, pubUrl, 'mixFinalPubImg')
      deliveryVerification = {
        matchesFinalState: anonPub?.publication_status === 'Published' && pubProbe.ok,
        detail: `anonStatus=${anonPub?.publication_status ?? 'null'}, pubImgHTTP=${pubProbe.status ?? pubProbe.reason}`,
      }
    } else if (mixFinalProj?.publication_status === 'Draft') {
      const [{ data: anonDraft }, delivRes] = await Promise.all([
        anonClient.from('projects').select('id').eq('slug', concSlug),
        callEdge(activeToken, 'cloudinary-delivery-url', { projectId: concProjectId }),
      ])
      const signedProbe = await safeFetchValidatedUrl(
        fetch,
        delivRes.data?.mediaUrls?.[concImg.id]?.fullUrl,
        'mixFinalSignedImg'
      )
      deliveryVerification = {
        matchesFinalState: Array.isArray(anonDraft) && anonDraft.length === 0 && signedProbe.ok,
        detail: `anonRows=${anonDraft?.length ?? -1}, signedDraftImgHTTP=${signedProbe.status ?? signedProbe.reason}`,
      }
    }

    const mixEval = evaluateMixedConcurrencyRace({
      draftCall: { operationId: opMixDraft, httpStatus: mixDraftRaw.status, httpOk: mixDraftRaw.ok, data: mixDraftRaw.data, startedAt: dStart, finishedAt: mixDraftRaw.finishedAt },
      publishCall: { operationId: opMixPub, httpStatus: mixPubRaw.status, httpOk: mixPubRaw.ok, data: mixPubRaw.data, startedAt: pStart, finishedAt: mixPubRaw.finishedAt },
      finalProject: mixFinalProj,
      finalMediaRows: mixFinalMedia || [],
      expectedAssetIdsByMediaId: { [concImg.id]: concImg.cloudinary_asset_id },
      opAuditRows: mixOpAuditRows || [],
      activeOpsCount: mixActiveOps ?? -1,
      orphanCount: mixRec.data?.orphanCount ?? -1,
      deliveryVerification,
    })
    recorder.record('CONC-01B_MIXED_PUBLISH_UNPUBLISH_RACE', mixEval.passed, mixEval.detail)

    // 3d. Assertion C: Unregistered upload orphan sweep + clean Draft settle on Project A
    await callEdge(activeToken, 'cloudinary-verify-asset', {
      action: 'sync_visibility',
      projectId: concProjectId,
      targetStatus: 'Draft',
    }).catch(() => {})

    const orphanSign = await callEdge(activeToken, 'cloudinary-sign-upload', {
      projectId: concProjectId,
      mediaType: 'Image',
      fileName: 'unregistered-orphan.webp',
      mimeType: 'image/webp',
      fileSizeBytes: img3Buf.length,
    })
    const orphanUp = orphanSign.ok ? await uploadBuffer(img3Buf, 'unregistered-orphan.webp', 'image/webp', orphanSign.data) : { ok: false }
    const concRecSweep = await callEdge(activeToken, 'cloudinary-verify-asset', {
      action: 'reconcile_project',
      projectId: concProjectId,
      cleanupOrphans: true,
    })
    const concRecVerify = await callEdge(activeToken, 'cloudinary-verify-asset', {
      action: 'reconcile_project',
      projectId: concProjectId,
      cleanupOrphans: false,
    })
    const concOrphanPassed =
      orphanUp.ok && concRecSweep.data?.orphanCount >= 1 && concRecVerify.data?.orphanCount === 0

    recorder.record(
      'CONC-01C_ORPHAN_RECONCILE_SETTLED',
      concOrphanPassed,
      `uploaded=${orphanUp.ok}, swept=${concRecSweep.data?.orphanCount}, remainingOrphans=${concRecVerify.data?.orphanCount}`
    )

    if (!concAPassed || !mixEval.passed || !concOrphanPassed) {
      recorder.skip(
        'PUBMEDIA-01_PUBLISHED_CRUD_AND_REGEN',
        `Skipped: concurrency prerequisites failed (concA=${concAPassed}, mixB=${mixEval.passed}, orphanC=${concOrphanPassed}).`
      )
    } else {
      // 4. ISOLATED PROJECT B — Published Project Media CRUD & Multi-Generation Cycle
      const { data: createdB, error: cErrB } = await supabase
        .from('projects')
        .insert({
          slug: pubCrudSlug,
          title: 'Phase 12.6 Published Media CRUD Study',
          short_description: 'Isolated project dedicated to Published media CRUD & generation checks.',
          sector: 'Residential',
          project_status: 'Concept',
          publication_status: 'Draft',
          cover_image: {},
        })
        .select('id, active_publication_op_id')
        .single()
      if (cErrB || !createdB?.id) throw new Error(`Create Project B failed: ${cErrB?.message}`)
      pubMediaProjectId = createdB.id

      const baseImg = await uploadAndSave(pubMediaProjectId, img1Buf, 'base-exterior.webp', 'image/webp', 'Image', true)
      const baseDraw = await uploadAndSave(pubMediaProjectId, img2Buf, 'base-plan.webp', 'image/webp', 'Architectural Drawing')

      const invokeAdmin = (fn, body) => callEdge(activeToken, fn, body)
      const pubG1 = await executePublishWithContract({
        callEdge: invokeAdmin,
        fetchAnonProject: async (s) =>
          (
            await anonClient
              .from('projects')
              .select('id, publication_status, cover_image, media:project_media(id, url, poster_url)')
              .eq('slug', s)
              .maybeSingle()
          ).data,
        fetchUrl: fetch,
        projectId: pubMediaProjectId,
        testSlug: pubCrudSlug,
        mediaIds: { imageId: baseImg.id, drawingId: baseDraw.id, videoId: '' },
      }).catch(() => ({ passed: false }))

      // Ensure Project B is Published with zero active locks before Published CRUD
      const [{ data: bReadyProj }, { count: bActiveOps }] = await Promise.all([
        supabase
          .from('projects')
          .select('publication_status, active_publication_op_id')
          .eq('id', pubMediaProjectId)
          .single(),
        supabase
          .from('project_publication_ops')
          .select('id', { count: 'exact', head: true })
          .eq('project_id', pubMediaProjectId)
          .eq('status', 'in_progress'),
      ])

      if (bReadyProj?.publication_status !== 'Published' || bReadyProj?.active_publication_op_id !== null || bActiveOps !== 0) {
        recorder.skip(
          'PUBMEDIA-01_PUBLISHED_CRUD_AND_REGEN',
          `Skipped: Project B readiness check failed (status=${bReadyProj?.publication_status}, activeOp=${bReadyProj?.active_publication_op_id}, pubG1=${pubG1?.passed}).`
        )
      } else {
        const addedPubImg = await uploadAndSave(pubMediaProjectId, img3Buf, 'pub-add-render.webp', 'image/webp', '3D Render')
        const addedPubVid = await uploadAndSave(pubMediaProjectId, vidBuf, 'pub-add-video.mp4', 'video/mp4', 'Video')
        const replacedPubImg = await uploadAndSave(pubMediaProjectId, img1Buf, 'pub-replaced.webp', 'image/webp', '3D Render', false, addedPubImg.id)

        const { error: covErr } = await supabase.rpc('set_project_cover_media', { p_project_id: pubMediaProjectId, p_media_id: baseDraw.id })
        const { error: reordErr } = await supabase.rpc('reorder_project_media', {
          p_project_id: pubMediaProjectId,
          p_media_ids: [baseDraw.id, replacedPubImg.id, addedPubVid.id, baseImg.id],
        })
        const delPubRes = await callEdge(activeToken, 'cloudinary-delete-asset', {
          action: 'delete_media',
          projectId: pubMediaProjectId,
          mediaId: baseImg.id,
        })

        const { data: anonAfterPubEdits } = await anonClient
          .from('projects')
          .select('id, publication_status, media:project_media(id, url, poster_url, cloudinary_delivery_type)')
          .eq('slug', pubCrudSlug)
          .maybeSingle()

        const pubAddedVidUrls = [
          { label: 'vid', url: anonAfterPubEdits?.media?.find((x) => x.id === addedPubVid.id)?.url },
          { label: 'poster', url: anonAfterPubEdits?.media?.find((x) => x.id === addedPubVid.id)?.poster_url },
          { label: 'replImg', url: anonAfterPubEdits?.media?.find((x) => x.id === replacedPubImg.id)?.url },
          { label: 'draw', url: anonAfterPubEdits?.media?.find((x) => x.id === baseDraw.id)?.url },
        ]
        const pubEditProbes = await Promise.all(pubAddedVidUrls.map((u) => safeFetchValidatedUrl(fetch, u.url, u.label)))

        const unpubAfterEdits = await executeUnpublishWithContract({
          callEdge: invokeAdmin,
          fetchAnonProjectList: async (s) => (await anonClient.from('projects').select('id').eq('slug', s)).data,
          fetchUrl: fetch,
          projectId: pubMediaProjectId,
          testSlug: pubCrudSlug,
          prevUrls: pubEditProbes.map((p) => ({ label: p.label, url: p.url })),
          expectedAssetCount: 3,
          onWaitLog: (m) => console.log(`  ${m}`),
        })

        const repubNewGen = await executePublishWithContract({
          callEdge: invokeAdmin,
          fetchAnonProject: async (s) =>
            (
              await anonClient
                .from('projects')
                .select('id, publication_status, cover_image, media:project_media(id, url, poster_url)')
                .eq('slug', s)
                .maybeSingle()
            ).data,
          fetchUrl: fetch,
          projectId: pubMediaProjectId,
          testSlug: pubCrudSlug,
          mediaIds: { imageId: replacedPubImg.id, drawingId: baseDraw.id, videoId: addedPubVid.id },
        })

        const oldUrlsStillDead = await Promise.all(
          pubEditProbes.map((p) => safeFetchValidatedUrl(fetch, p.url, `retired_${p.label}`))
        )

        recorder.record(
          'PUBMEDIA-01_PUBLISHED_CRUD_AND_REGEN',
          addedPubImg.cloudinary_delivery_type === 'upload' &&
            addedPubVid.cloudinary_delivery_type === 'upload' &&
            !covErr &&
            !reordErr &&
            delPubRes.ok &&
            pubEditProbes.every((p) => p.ok) &&
            unpubAfterEdits.passed &&
            repubNewGen.passed &&
            oldUrlsStillDead.every((o) => !o.skippedFetch && !o.ok),
          `pubEditProbes=[${pubEditProbes.map((p) => `${p.label}=${p.status}`).join(',')}], unpubLocked=${unpubAfterEdits.passed}, repubGen=${repubNewGen.contract?.publicationGeneration}, retiredDead=${oldUrlsStillDead.every((o) => !o.ok)}`
        )
      }
    }
  } catch (err) {
    fatalError = err?.message || String(err)
    console.error('Phase 12.6 Acceptance Error:', fatalError)
    process.exitCode = 1
    if (!recorder.has('CONC-01A_CONTROLLED_OVERLAP_REJECT')) {
      recorder.skip('CONC-01A_CONTROLLED_OVERLAP_REJECT', `Skipped due to earlier fatal error: ${fatalError}`)
    }
    if (!recorder.has('CONC-01B_MIXED_PUBLISH_UNPUBLISH_RACE')) {
      recorder.skip('CONC-01B_MIXED_PUBLISH_UNPUBLISH_RACE', `Skipped due to earlier fatal error: ${fatalError}`)
    }
    if (!recorder.has('CONC-01C_ORPHAN_RECONCILE_SETTLED')) {
      recorder.skip('CONC-01C_ORPHAN_RECONCILE_SETTLED', `Skipped due to earlier fatal error: ${fatalError}`)
    }
    if (!recorder.has('PUBMEDIA-01_PUBLISHED_CRUD_AND_REGEN')) {
      recorder.skip('PUBMEDIA-01_PUBLISHED_CRUD_AND_REGEN', `Skipped due to earlier fatal error: ${fatalError}`)
    }
  } finally {
    const callAdminCleanup = (fn, body) => callEdge(activeToken, fn, body)

    if (!concProjectId) {
      recorder.notApplicable('CLEANUP-01_CONC_PROJECT_ZERO', 'Project A was never created.')
    } else {
      const cleanConc = await inspectAndCleanupVerifiedTempProject({
        supabase,
        callEdge: callAdminCleanup,
        projectId: concProjectId,
        requiredSlugPrefix: 'tmp-phase12-conc-',
      })
      recorder.record('CLEANUP-01_CONC_PROJECT_ZERO', Boolean(cleanConc.cleanupVerified), JSON.stringify(cleanConc))
    }

    if (!pubMediaProjectId) {
      recorder.notApplicable('CLEANUP-02_PUBMEDIA_PROJECT_ZERO', 'Project B was never created.')
    } else {
      const cleanPub = await inspectAndCleanupVerifiedTempProject({
        supabase,
        callEdge: callAdminCleanup,
        projectId: pubMediaProjectId,
        requiredSlugPrefix: 'tmp-phase12-pubcrud-',
      })
      recorder.record('CLEANUP-02_PUBMEDIA_PROJECT_ZERO', Boolean(cleanPub.cleanupVerified), JSON.stringify(cleanPub))
    }

    const summary = recorder.summary()
    if (summary.failed > 0 || fatalError) process.exitCode = 1
    console.log('\n=== PHASE 12.6 ACCEPTANCE SUMMARY ===')
    console.log(JSON.stringify({ ...summary, fatalError: fatalError || null }, null, 2))
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {})
  }
}

main().catch((err) => {
  console.error('Phase 12.6 Unhandled Fatal Error:', err?.message || err)
  process.exit(1)
})
