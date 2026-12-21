/**
 * Deterministic Mocked Security Regression Suite — Phase 12.6.3
 * Covers all 15 required security scenarios:
 *  1. Lease expiration while waiting for a row lock (clock_timestamp vs now)
 *  2. Stale operation attempting lease renewal
 *  3. Deletion vs new upload authorization
 *  4. Deletion vs media registration
 *  5. Deletion vs publication
 *  6. Deletion vs media replacement / cover / reorder
 *  7. Concurrent deletion requests
 *  8. Previously issued upload signature completing late (revocation + tombstone)
 *  9. Deletion interrupted during Cloudinary sweep
 * 10. Recovery after an expired deletion operation
 * 11. Stale worker attempting external mutation
 * 12. Final database deletion eligibility (invoking delete_eligible_draft_project)
 * 13. Exact 4-bucket Cloudinary inventory verification
 * 14. Unrelated asset protection + authoritative upload validation rejection
 * 15. Recovery manifest creation on incomplete cleanup
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { inspectAndCleanupVerifiedTempProject } from './e2eVisibilityHelpers.mjs'

const results = []
async function runCase(name, fn) {
  try {
    await fn()
    results.push({ name, passed: true })
    console.log(`[PASS] ${name}`)
  } catch (err) {
    results.push({ name, passed: false, error: err?.message || String(err) })
    console.error(`[FAIL] ${name}: ${err?.message || err}`)
    process.exitCode = 1
  }
}

const mig006 = fs.readFileSync(
  'D:/KSA-Associates/frontend/supabase/migrations/006_lease_clock_and_deletion_authority.sql',
  'utf8'
)
const rollback006 = fs.readFileSync(
  'D:/KSA-Associates/frontend/supabase/rollbacks/006_lease_clock_and_deletion_authority_rollback.sql',
  'utf8'
)
const verify006Sql = fs.readFileSync(
  'D:/KSA-Associates/frontend/supabase/tests/006_lease_clock_and_deletion_authority_verification.sql',
  'utf8'
)
const sharedSrc = fs.readFileSync(
  'D:/KSA-Associates/frontend/supabase/functions/_shared/cloudinary.ts',
  'utf8'
)
const signSrc = fs.readFileSync(
  'D:/KSA-Associates/frontend/supabase/functions/cloudinary-sign-upload/index.ts',
  'utf8'
)
const verifyEdgeSrc = fs.readFileSync(
  'D:/KSA-Associates/frontend/supabase/functions/cloudinary-verify-asset/index.ts',
  'utf8'
)
const deleteEdgeSrc = fs.readFileSync(
  'D:/KSA-Associates/frontend/supabase/functions/cloudinary-delete-asset/index.ts',
  'utf8'
)
const adminProjSrc = fs.readFileSync(
  'D:/KSA-Associates/frontend/src/services/adminProjectsService.js',
  'utf8'
)

/**
 * Deterministic in-memory state machine faithfully modeling PostgreSQL Migration 006
 * clock_timestamp() lease semantics, deletion authority, upload reservations, and tombstones.
 */
function makePg006Simulator() {
  const projId = '11111111-1111-4111-8111-111111111111'
  const media1Id = '22222222-2222-4222-8222-222222222222'
  let wallClockMs = 1700000000000
  let lockHeldUntilWallMs = 0

  const state = {
    project: {
      id: projId,
      slug: 'sim-006-study',
      publication_status: 'Draft',
      publication_generation: 0,
      cover_image: { url: 'https://res.cloudinary.com/psau0jgt/image/authenticated/v1/m1.webp', source_media_id: media1Id },
      active_publication_op_id: null,
      active_publication_state: 'idle',
      active_publication_expires_at: null,
      inquiriesCount: 0,
    },
    media: [
      {
        id: media1Id,
        project_id: projId,
        cloudinary_asset_id: 'asset-immutable-001',
        cloudinary_public_id: `ksa/projects/${projId}/draft/m1`,
        draft_cloudinary_public_id: `ksa/projects/${projId}/draft/m1`,
        cloudinary_resource_type: 'image',
        cloudinary_delivery_type: 'authenticated',
      },
    ],
    ops: new Map(),
    uploadAuths: new Map(),
    tombstones: new Map(),
    deletedProjects: new Set(),
    cloudinary: new Map([
      [`image:authenticated:ksa/projects/${projId}/draft/m1`, { asset_id: 'asset-immutable-001', format: 'webp', bytes: 120000, resource_type: 'image', type: 'authenticated' }],
    ]),
  }

  return {
    state,
    projId,
    media1Id,
    advanceClockMs: (ms) => {
      wallClockMs += ms
    },
    nowWallMs: () => wallClockMs,
    simulateRowLockWaitUntil: (targetWallMs) => {
      lockHeldUntilWallMs = targetWallMs
    },
    // Models READ COMMITTED transaction starting at `txnStartNowMs` waiting for row lock until `lockHeldUntilWallMs`
    acquirePublicationOpWithClock: ({ opId, targetStatus, ttlMs = 90000, txnStartNowMs = wallClockMs, waitForRowLock = false }) => {
      if (waitForRowLock && lockHeldUntilWallMs > wallClockMs) {
        wallClockMs = lockHeldUntilWallMs
      }
      // Note: post-lock comparison MUST use wallClockMs (clock_timestamp()), NEVER txnStartNowMs (now())!
      void txnStartNowMs
      if (state.deletedProjects.has(projId)) return { errorCode: 'P0002' }

      const active = state.project.active_publication_op_id
        ? state.ops.get(state.project.active_publication_op_id)
        : null

      if (active && active.status === 'in_progress') {
        if (active.lockExpiresAtMs > wallClockMs) {
          return {
            acquired: false,
            conflict: true,
            reason: active.targetStatus === 'Delete' ? 'project_deletion_active' : 'concurrent_operation_active',
            activeOpId: active.id,
          }
        }
        active.status = 'expired_recovered'
        if ((active.targetStatus === 'Delete' || state.project.active_publication_state === 'deletion_failed') && targetStatus === 'Published') {
          state.project.active_publication_op_id = null
          state.project.active_publication_state = 'recovery_required'
          return {
            acquired: false,
            conflict: true,
            reason: 'reconciliation_required_after_deletion_failure',
            recoveredStaleOpId: active.id,
          }
        }
      }

      if (state.project.active_publication_state === 'deletion_failed' && targetStatus === 'Published') {
        return { acquired: false, conflict: true, reason: 'reconciliation_required_after_deletion_failure' }
      }

      const exp = wallClockMs + ttlMs
      state.ops.set(opId, { id: opId, targetStatus, status: 'in_progress', lockExpiresAtMs: exp })
      state.project.active_publication_op_id = opId
      state.project.active_publication_state = targetStatus === 'Published' ? 'publishing' : 'unpublishing'
      state.project.active_publication_expires_at = new Date(exp).toISOString()
      return {
        acquired: true,
        conflict: false,
        operationId: opId,
        recoveredStaleOpId: active?.status === 'expired_recovered' ? active.id : null,
      }
    },
    assertOpHeldWithMargin: ({ opId, extendMs = 0 }) => {
      const op = state.ops.get(opId)
      if (!op || op.status !== 'in_progress' || state.project.active_publication_op_id !== opId || op.lockExpiresAtMs <= wallClockMs) {
        return { held: false, errorCode: '40001' }
      }
      if (extendMs > 0) {
        op.lockExpiresAtMs = Math.max(op.lockExpiresAtMs, wallClockMs + extendMs)
        state.project.active_publication_expires_at = new Date(op.lockExpiresAtMs).toISOString()
      }
      return { held: true, lockExpiresAtMs: op.lockExpiresAtMs }
    },
    reserveUploadAuth: ({ publicId }) => {
      if (state.deletedProjects.has(projId)) return { errorCode: 'P0002' }
      const active = state.project.active_publication_op_id ? state.ops.get(state.project.active_publication_op_id) : null
      if (active && active.status === 'in_progress' && active.lockExpiresAtMs > wallClockMs) {
        return { errorCode: '40001' }
      }
      const sigExp = wallClockMs + 3600 * 1000
      state.uploadAuths.set(publicId, {
        publicId,
        status: 'issued',
        signatureExpiresAtMs: sigExp,
      })
      return { reserved: true, publicId, signatureExpiresAtMs: sigExp }
    },
    acquireDeletionOp: ({ opId, ttlMs = 90000 }) => {
      if (state.deletedProjects.has(projId)) {
        const tb = state.tombstones.get(projId)
        return tb ? { acquired: false, alreadyDeleted: true, tombstoneStatus: tb.status } : { errorCode: 'P0002' }
      }
      const active = state.project.active_publication_op_id ? state.ops.get(state.project.active_publication_op_id) : null
      if (active && active.status === 'in_progress') {
        if (active.lockExpiresAtMs > wallClockMs) {
          return {
            acquired: false,
            conflict: true,
            reason: active.targetStatus === 'Delete' ? 'project_deletion_active' : 'concurrent_operation_active',
            activeOpId: active.id,
          }
        }
        active.status = 'expired_recovered'
      }
      if (state.project.publication_status !== 'Draft') return { errorCode: '42501' }
      if (state.project.inquiriesCount > 0) return { errorCode: '23503' }

      let outstanding = 0
      let maxSigExp = 0
      for (const ua of state.uploadAuths.values()) {
        if (ua.status === 'issued') ua.status = 'revoked'
        if (ua.status === 'revoked' && ua.signatureExpiresAtMs > wallClockMs) {
          outstanding += 1
          maxSigExp = Math.max(maxSigExp, ua.signatureExpiresAtMs)
        }
      }
      const exp = wallClockMs + ttlMs
      state.ops.set(opId, { id: opId, targetStatus: 'Delete', status: 'in_progress', lockExpiresAtMs: exp })
      state.project.active_publication_op_id = opId
      state.project.active_publication_state = 'deleting'
      state.project.active_publication_expires_at = new Date(exp).toISOString()
      return {
        acquired: true,
        conflict: false,
        operationId: opId,
        recoveredStaleOpId: active?.status === 'expired_recovered' ? active.id : null,
        outstandingAuthCount: outstanding,
        maxSignatureExpiresAtMs: maxSigExp || null,
      }
    },
    releaseDeletionOp: ({ opId, finalStatus = 'failed' }) => {
      const op = state.ops.get(opId)
      if (!op || op.targetStatus !== 'Delete' || op.status !== 'in_progress' || state.project.active_publication_op_id !== opId || op.lockExpiresAtMs <= wallClockMs) {
        return { errorCode: '40001' }
      }
      op.status = finalStatus
      state.project.active_publication_op_id = null
      state.project.active_publication_state = finalStatus === 'failed' ? 'deletion_failed' : 'idle'
      return { released: true }
    },
    mutateMediaOrCoverOrMeta: () => {
      if (state.deletedProjects.has(projId)) return { errorCode: 'P0002' }
      const active = state.project.active_publication_op_id ? state.ops.get(state.project.active_publication_op_id) : null
      if (state.project.active_publication_state === 'deleting' && active && active.targetStatus === 'Delete' && active.status === 'in_progress' && active.lockExpiresAtMs > wallClockMs) {
        return { errorCode: '40001' }
      }
      return { ok: true }
    },
    completeDeletionOp: ({ opId }) => {
      const op = state.ops.get(opId)
      if (!op || op.targetStatus !== 'Delete' || op.status !== 'in_progress' || state.project.active_publication_op_id !== opId || op.lockExpiresAtMs <= wallClockMs) {
        return { errorCode: '40001' }
      }
      if (state.project.publication_status !== 'Draft') return { errorCode: '42501' }
      if (state.project.inquiriesCount > 0) return { errorCode: '23503' }

      let outstanding = 0
      let maxSigExp = 0
      for (const ua of state.uploadAuths.values()) {
        if (ua.status === 'issued') ua.status = 'revoked'
        if (ua.status === 'revoked' && ua.signatureExpiresAtMs > wallClockMs) {
          outstanding += 1
          maxSigExp = Math.max(maxSigExp, ua.signatureExpiresAtMs)
        }
      }
      state.media = []
      state.project.cover_image = {}
      op.status = 'completed'
      if (outstanding > 0) {
        state.tombstones.set(projId, {
          projectId: projId,
          maxSignatureExpiresAtMs: maxSigExp,
          status: 'pending_reconcile',
        })
      }
      state.deletedProjects.add(projId)
      return {
        deleted: true,
        tombstoneRecorded: outstanding > 0,
        outstandingAuthCount: outstanding,
        permanentZeroResidueGuaranteed: outstanding === 0,
      }
    },
    reconcileTombstone: ({ zeroAssetsVerified }) => {
      const tb = state.tombstones.get(projId)
      if (!tb) return { found: false, settled: true }
      if (zeroAssetsVerified && wallClockMs > tb.maxSignatureExpiresAtMs) {
        state.tombstones.delete(projId)
        return { found: true, settled: true }
      }
      return { found: true, settled: false }
    },
  }
}

// 1. Lease expiration while waiting for row lock (clock_timestamp vs stale now())
await runCase('SEC-MOCK-01_CLOCK_EXPIRY_AFTER_LOCK_WAIT', async () => {
  const sim = makePg006Simulator()
  const txnStart = sim.nowWallMs()
  const acq1 = sim.acquirePublicationOpWithClock({ opId: 'op-1', targetStatus: 'Published', ttlMs: 200 })
  assert.equal(acq1.acquired, true)

  // Txn2 starts at T0+100ms BEFORE lock expiry (T0+200ms), but waits for row lock until T0+350ms AFTER expiry!
  const txn2StartNow = txnStart + 100
  sim.simulateRowLockWaitUntil(txnStart + 350)
  const acq2 = sim.acquirePublicationOpWithClock({
    opId: 'op-2',
    targetStatus: 'Draft',
    txnStartNowMs: txn2StartNow,
    waitForRowLock: true,
  })
  assert.equal(acq2.acquired, true)
  assert.equal(acq2.recoveredStaleOpId, 'op-1')

  // Stale op-1 cannot pass guard afterward
  assert.deepEqual(sim.assertOpHeldWithMargin({ opId: 'op-1' }), { held: false, errorCode: '40001' })

  // Verify SQL 006 & SQL verification test explicitly use clock_timestamp() and NOT stale now()
  assert.match(mig006, /pg_catalog\.clock_timestamp\(\)/)
  assert.match(verify006Sql, /pg_catalog\.pg_sleep\(/)
  assert.doesNotMatch(
    mig006.slice(mig006.indexOf('CREATE OR REPLACE FUNCTION public.acquire_project_publication_op')),
    /lock_expires_at\s*(?:>|<=)\s*now\(\)/
  )
})

// 2. Stale operation attempting lease renewal
await runCase('SEC-MOCK-02_STALE_OP_LEASE_RENEWAL_REJECTED', async () => {
  const sim = makePg006Simulator()
  sim.acquirePublicationOpWithClock({ opId: 'op-renew-stale', targetStatus: 'Published', ttlMs: 500 })
  sim.advanceClockMs(600)
  const renewRes = sim.assertOpHeldWithMargin({ opId: 'op-renew-stale', extendMs: 45000 })
  assert.equal(renewRes.held, false)
  assert.equal(renewRes.errorCode, '40001')
  assert.match(verify006Sql, /assert_project_publication_op_held\(v_proj_id, v_op_pub, 45\)/)
})

// 3. Deletion vs new upload authorization
await runCase('SEC-MOCK-03_DELETION_VS_NEW_UPLOAD_AUTH', async () => {
  const sim = makePg006Simulator()
  const delAcq = sim.acquireDeletionOp({ opId: 'del-1' })
  assert.equal(delAcq.acquired, true)
  assert.deepEqual(sim.reserveUploadAuth({ publicId: 'ksa/projects/x/draft/new' }), { errorCode: '40001' })
  assert.match(signSrc, /reserve_project_upload_authorization/)
  assert.match(signSrc, /active_publication_state === 'deleting'/)
})

// 4. Deletion vs media registration
await runCase('SEC-MOCK-04_DELETION_VS_MEDIA_REGISTRATION', async () => {
  const sim = makePg006Simulator()
  sim.acquireDeletionOp({ opId: 'del-reg' })
  assert.deepEqual(sim.mutateMediaOrCoverOrMeta(), { errorCode: '40001' })
  assert.match(verifyEdgeSrc, /mark_project_upload_registered/)
  assert.match(mig006, /trg_guard_project_media_active_deletion/)
})

// 5. Deletion vs publication
await runCase('SEC-MOCK-05_DELETION_VS_PUBLICATION', async () => {
  const sim = makePg006Simulator()
  sim.acquireDeletionOp({ opId: 'del-pub' })
  const pubTry = sim.acquirePublicationOpWithClock({ opId: 'pub-conflict', targetStatus: 'Published' })
  assert.equal(pubTry.conflict, true)
  assert.equal(pubTry.reason, 'project_deletion_active')
  assert.match(verifyEdgeSrc, /reason === 'project_deletion_active'/)
})

// 6. Deletion vs media replacement, cover update & reorder
await runCase('SEC-MOCK-06_DELETION_VS_MEDIA_REPLACEMENT', async () => {
  const sim = makePg006Simulator()
  sim.acquireDeletionOp({ opId: 'del-mut' })
  assert.deepEqual(sim.mutateMediaOrCoverOrMeta(), { errorCode: '40001' })
  assert.match(mig006, /Project deletion authority or recovery lock is active\. Cover updates are blocked\./)
  assert.match(mig006, /Project deletion authority or recovery lock is active\. Media reordering is blocked\./)
  assert.match(mig006, /Project deletion or post-deletion recovery lock is active\. Ordinary modifications are blocked/)
})

// 7. Concurrent deletion requests
await runCase('SEC-MOCK-07_CONCURRENT_DELETION_REQUESTS', async () => {
  const sim = makePg006Simulator()
  const d1 = sim.acquireDeletionOp({ opId: 'del-a' })
  const d2 = sim.acquireDeletionOp({ opId: 'del-b' })
  assert.equal(d1.acquired, true)
  assert.equal(d2.acquired, false)
  assert.equal(d2.conflict, true)
  assert.equal(d2.reason, 'project_deletion_active')
  assert.match(deleteEdgeSrc, /acquire_project_deletion_op/)
})

// 8. Previously issued upload signature completing late
await runCase('SEC-MOCK-08_PREISSUED_UPLOAD_SIGNATURE_LATE', async () => {
  const sim = makePg006Simulator()
  const reserved = sim.reserveUploadAuth({ publicId: `ksa/projects/${sim.projId}/draft/late-1` })
  assert.equal(reserved.reserved, true)

  const delAcq = sim.acquireDeletionOp({ opId: 'del-tomb' })
  assert.equal(delAcq.acquired, true)
  assert.equal(delAcq.outstandingAuthCount, 1)

  const comp = sim.completeDeletionOp({ opId: 'del-tomb' })
  assert.equal(comp.deleted, true)
  assert.equal(comp.tombstoneRecorded, true)
  assert.equal(comp.permanentZeroResidueGuaranteed, false)

  // Before 1h expiry, tombstone remains unsettled even with 0 current Cloudinary assets
  assert.deepEqual(sim.reconcileTombstone({ zeroAssetsVerified: true }), { found: true, settled: false })

  // After 3600s signature expiration + 0 verified assets, tombstone settles cleanly
  sim.advanceClockMs(3601 * 1000)
  assert.deepEqual(sim.reconcileTombstone({ zeroAssetsVerified: true }), { found: true, settled: true })
  assert.match(verifyEdgeSrc, /claim_deleted_project_tombstones_for_sweep/)
  assert.match(deleteEdgeSrc, /postDeleteCloudinaryInventoryZero/)
  assert.doesNotMatch(deleteEdgeSrc, /permanentZeroResidueGuaranteed/)
})

// 9. Deletion interrupted during Cloudinary sweep
await runCase('SEC-MOCK-09_DELETION_INTERRUPTED_DURING_SWEEP', async () => {
  const sim = makePg006Simulator()
  sim.acquireDeletionOp({ opId: 'del-fail' })
  const rel = sim.releaseDeletionOp({ opId: 'del-fail', finalStatus: 'failed' })
  assert.equal(rel.released, true)
  assert.equal(sim.state.project.active_publication_state, 'deletion_failed')
  assert.equal(sim.state.project.active_publication_op_id, null)
  // Cannot publish while deletion_failed without reconciliation
  const pubTry = sim.acquirePublicationOpWithClock({ opId: 'pub-after-del-fail', targetStatus: 'Published' })
  assert.equal(pubTry.conflict, true)
  assert.equal(pubTry.reason, 'reconciliation_required_after_deletion_failure')
  assert.match(deleteEdgeSrc, /release_project_deletion_op/)
})

// 10. Recovery after an expired deletion operation
await runCase('SEC-MOCK-10_EXPIRED_DELETION_OP_RECOVERY', async () => {
  const sim = makePg006Simulator()
  sim.acquireDeletionOp({ opId: 'del-expired', ttlMs: 1000 })
  sim.advanceClockMs(1500)
  // Stale deletion op cannot release or complete
  assert.deepEqual(sim.releaseDeletionOp({ opId: 'del-expired' }), { errorCode: '40001' })
  assert.deepEqual(sim.completeDeletionOp({ opId: 'del-expired' }), { errorCode: '40001' })
  // Fresh deletion op cleanly recovers expired lock and completes deletion
  const retryDel = sim.acquireDeletionOp({ opId: 'del-retry', ttlMs: 90000 })
  assert.equal(retryDel.acquired, true)
  assert.equal(retryDel.recoveredStaleOpId, 'del-expired')
  const comp = sim.completeDeletionOp({ opId: 'del-retry' })
  assert.equal(comp.deleted, true)
})

// 11. Stale worker attempting external mutation
await runCase('SEC-MOCK-11_STALE_WORKER_EXTERNAL_MUTATION_FENCED', async () => {
  assert.match(deleteEdgeSrc, /const ensureLeaseOrFence = async/)
  assert.match(deleteEdgeSrc, /fencedBeforeExternalMutation:\s*true/)
  assert.match(verifyEdgeSrc, /assertOperationLeaseWithMargin/)
  assert.match(sharedSrc, /LEASE_MIN_REMAINING_SECONDS/)
  assert.match(sharedSrc, /AbortSignal\.timeout/)
})

// 12. Final DB deletion eligibility & no bypass of delete_eligible_draft_project
await runCase('SEC-MOCK-12_FINAL_DB_DELETION_ELIGIBILITY', async () => {
  const sim = makePg006Simulator()
  sim.state.project.inquiriesCount = 1
  const blocked = sim.acquireDeletionOp({ opId: 'del-inq' })
  assert.equal(blocked.errorCode, '23503')
  assert.match(mig006, /v_del_result := public\._execute_eligible_draft_project_delete\(p_project_id, v_actor_id\);/)
  assert.match(mig006, /Projects linked to client inquiries cannot be deleted\./)
  assert.match(rollback006, /DROP TABLE IF EXISTS public\.deleted_project_tombstones/)
  assert.match(adminProjSrc, /40001/)
})

// 13. Exact 4-bucket paginated Cloudinary inventory verification
await runCase('SEC-MOCK-13_EXACT_CLOUDINARY_INVENTORY_VERIFICATION', async () => {
  assert.match(sharedSrc, /deliveryType: 'authenticated'/)
  assert.match(sharedSrc, /deliveryType: 'upload'/)
  assert.match(sharedSrc, /resourceType: 'image'/)
  assert.match(sharedSrc, /resourceType: 'video'/)
  assert.match(sharedSrc, /next_cursor/)
  assert.match(deleteEdgeSrc, /sweepAndVerifyProjectBuckets/)
  assert.match(deleteEdgeSrc, /!sweepRes\.ok \|\| combinedFailed\.length > 0 \|\| remainingCloudinaryAssets > 0/)
})

// 14. Unrelated asset protection & authoritative validation rejection (updated for SEC-16 atomic SQL registration)
await runCase('SEC-MOCK-14_UNRELATED_ASSET_PROTECTION', async () => {
  assert.match(mig006, /Asset identity already registered\./)
  assert.match(verifyEdgeSrc, /auth\.serviceClient\.rpc\('mark_project_upload_registered'/)
  assert.match(verifyEdgeSrc, /auth\.serviceClient\.rpc\('finalize_project_upload_registration'/)
  assert.match(verifyEdgeSrc, /Verified asset metadata does not match upload\./)
  assert.match(verifyEdgeSrc, /bytes > \(isVideo \? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES\)/)
  assert.match(sharedSrc, /publicId\.startsWith\(prefix\)/)
  assert.match(sharedSrc, /!publicId\.includes\('\.\.'\)/)
})

// 15. Recovery manifest creation on failed cleanup
await runCase('SEC-MOCK-15_RECOVERY_MANIFEST_CREATED', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ksa-sec-manifest-'))
  const mockDb = {
    from: (table) => ({
      select: (_cols, opts) => ({
        eq: () => {
          if (opts?.head) return Promise.resolve({ count: 1, error: null })
          if (table === 'projects') {
            return {
              maybeSingle: async () => ({
                data: {
                  id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
                  slug: 'tmp-phase12-e2e-secfail',
                  publication_status: 'Draft',
                  active_publication_op_id: null,
                  active_publication_expires_at: null,
                },
                error: null,
              }),
            }
          }
          return Promise.resolve({ data: [{ id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' }], error: null })
        },
      }),
    }),
    rpc: async () => ({ error: { message: 'Injected failure' } }),
  }
  const rep = await inspectAndCleanupVerifiedTempProject({
    supabase: mockDb,
    manifestDir: tmpDir,
    callEdge: async () => ({ ok: false, status: 502, data: { error: 'Cloudinary timeout' } }),
    projectId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  })
  assert.equal(rep.cleanupVerified, false)
  assert.ok(rep.recoveryManifestPath && fs.existsSync(rep.recoveryManifestPath))
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

// 16. Unforgeable trigger authorization rejects forged GUCs & direct token writes
await runCase('SEC-MOCK-16_UNFORGEABLE_TRIGGER_AUTH_REJECTS_GUC', async () => {
  assert.doesNotMatch(mig006, /current_setting\(['"]ksa\.active_delete_op_id['"]/i)
  assert.match(mig006, /REVOKE ALL ON public\.deletion_authority_tx_tokens FROM PUBLIC, anon, authenticated;/)
  assert.match(mig006, /public\._has_valid_deletion_authority_token/)
  assert.match(verify006Sql, /set_config\('ksa\.active_delete_op_id', v_op_del::text, true\)/)
  assert.match(verify006Sql, /Forged GUC bypassed project update trigger!/)
})

// 17. Expired deletion lock stays locked in recovery_required until reconciliation succeeds (updated for SEC-17b fail-closed 503)
await runCase('SEC-MOCK-17_EXPIRED_DELETION_STAYS_LOCKED_FOR_RECOVERY', async () => {
  assert.match(mig006, /_project_in_deletion_or_recovery_lock/)
  assert.match(mig006, /complete_project_deletion_recovery/)
  assert.match(mig006, /active_publication_state IN \('deleting', 'deletion_failed', 'recovery_required'\)/)
  assert.match(mig006, /acquire_media_deletion_recovery_op/)
  assert.match(mig006, /complete_media_deletion_recovery_op/)
  assert.match(verifyEdgeSrc, /if \(action === 'reconcile_project'\)[\s\S]*503/)
  assert.match(verify006Sql, /Damaged project restored normal operation without verification!/)
})

// 18. Registered replayable authorizations + 15m grace window + 2-pass settlement & backoff
await runCase('SEC-MOCK-18_REGISTERED_REPLAY_AND_TWO_PASS_SETTLEMENT', async () => {
  assert.match(mig006, /ua\.status IN \('issued', 'registered', 'revoked'\)/)
  assert.match(mig006, /settlement_after_at timestamptz NOT NULL/)
  assert.match(mig006, /zero_inventory_passes integer NOT NULL DEFAULT 0/)
  assert.match(mig006, /v_next_passes >= 2 AND v_now >= v_tombstone\.settlement_after_at/)
  assert.match(mig006, /retry_count integer NOT NULL DEFAULT 0/)
  assert.match(mig006, /last_error text NOT NULL DEFAULT ''/)
  assert.match(verify006Sql, /Expected Pass 1 unsettled/)
  assert.match(verify006Sql, /Tombstone failed 2nd-pass settlement past interval & grace/)
})

// 19. Cron automatic tombstone reconciliation auth scope & zero idle Cloudinary API calls
await runCase('SEC-MOCK-19_CRON_TOMBSTONE_AUTH_AND_ZERO_IDLE_CALLS', async () => {
  const cronSql = fs.readFileSync(
    'D:/KSA-Associates/frontend/supabase/manual/setup_tombstone_reconcile_cron.sql',
    'utf8'
  )
  assert.match(sharedSrc, /verifyTombstoneCronRequest/)
  assert.match(sharedSrc, /TOMBSTONE_RECONCILE_SECRET/)
  assert.match(verifyEdgeSrc, /if \(tombstones\.length === 0\)[\s\S]*checked: 0/)
  assert.doesNotMatch(cronSql.slice(cronSql.indexOf('Step 3')), /service_role/i)
  assert.match(cronSql, /SELECT net\.http_post\(/)
  assert.match(cronSql, /WHERE EXISTS \([\s\S]*FROM public\.deleted_project_tombstones/i)
})

// 20. Missing-RPC fail-closed checks + rollback preservation guard (updated for SEC-16 atomic registration)
await runCase('SEC-MOCK-20_FAIL_CLOSED_MISSING_RPC_AND_SAFE_ROLLBACK', async () => {
  assert.doesNotMatch(signSrc, /reserveErr\.code !== '42883'/)
  assert.match(signSrc, /reserveErr\.code === '42883' \|\| reserveErr\.code === 'PGRST202'[\s\S]*503/)
  assert.doesNotMatch(verifyEdgeSrc, /markRegErr\.code !== '42883'/)
  assert.match(verifyEdgeSrc, /Registration claim rejected or uncertain; asset preserved\./)
  assert.match(sharedSrc, /Required database lease-guard RPC \(Migration 005\/006\) is missing/)
  assert.match(rollback006, /Rollback blocked to prevent data\/cleanup loss/)
  assert.match(rollback006, /WHERE status <> 'cleaned'/)
})

// ============================================================================
// Behavioral Tests for Phase 12.6.6 SEC-01 through SEC-06
// ============================================================================

// SEC-01/02/03 Behavioral ACL + Service Boundary Rejection
await runCase('SEC-BEH-01_TRUSTED_SERVICE_ROLE_GATING', async () => {
  // Simulate Postgres ACL + _is_trusted_service_caller() gate for direct calls
  const aclServiceOnly = new Set([
    'complete_project_deletion_recovery',
    'complete_project_deletion_op',
    'claim_deleted_project_tombstones_for_sweep',
    'reconcile_deleted_project_tombstone',
    'reserve_project_upload_authorization',
    'mark_project_upload_registered',
  ])
  const callTrustedRpc = (fn, callerRole, { jwtRole = callerRole, postDeleteVerified = true } = {}) => {
    if (!aclServiceOnly.has(fn)) return { ok: true }
    if (callerRole !== 'service_role') return { ok: false, sqlstate: '42501', error: 'permission denied for function' }
    if (jwtRole === 'authenticated' || jwtRole === 'anon') return { ok: false, sqlstate: '42501' }
    if (fn === 'complete_project_deletion_op' && !postDeleteVerified) return { ok: false, sqlstate: '22023' }
    return { ok: true }
  }

  for (const fn of aclServiceOnly) {
    assert.deepEqual(callTrustedRpc(fn, 'anon'), { ok: false, sqlstate: '42501', error: 'permission denied for function' })
    assert.deepEqual(callTrustedRpc(fn, 'authenticated'), { ok: false, sqlstate: '42501', error: 'permission denied for function' })
    assert.deepEqual(callTrustedRpc(fn, 'service_role', { jwtRole: 'service_role' }), { ok: true })
    // Supports sb_secret_ PostgREST role switch where JWT role claim is null
    assert.deepEqual(callTrustedRpc(fn, 'service_role', { jwtRole: null }), { ok: true })
  }
  assert.deepEqual(callTrustedRpc('complete_project_deletion_op', 'service_role', { postDeleteVerified: false }), {
    ok: false,
    sqlstate: '22023',
  })

  // Confirm zero trusted RPC grants left on authenticated/anon/PUBLIC in Migration 006 SQL
  for (const fn of aclServiceOnly) {
    assert.match(mig006, new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}\\([^)]+\\) FROM PUBLIC, anon, authenticated;`))
    assert.match(mig006, new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}\\([^)]+\\) TO service_role;`))
  }
})

// SEC-02 Behavioral Post-Delete Verification & Delete Summary Integrity
await runCase('SEC-BEH-02_COMPLETE_DELETION_INVENTORY_VERIFY', async () => {
  const projId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  // Simulate Cloudinary bucket state where destroy returned HTTP 200 but re-inventory still finds 1 asset OR pagination truncation occurs
  const simulatePaginatedVerify = (pages, destroyResult = 'ok') => {
    const errors = []
    const remaining = []
    // Pass 1: destroy
    for (const pg of pages) {
      if (!pg.ok || !Array.isArray(pg.resources)) {
        errors.push('malformed_list')
        continue
      }
      for (const r of pg.resources) {
        if (!r.public_id.startsWith(`ksa/projects/${projId}/`)) errors.push('invalid_owner')
        else if (destroyResult !== 'ok' && destroyResult !== 'not found') errors.push(`destroy_${destroyResult}`)
      }
    }
    // Pass 2: fresh post-delete paginated re-list
    for (const pg of pages.postDeletePages || []) {
      if (!pg.ok || !Array.isArray(pg.resources)) errors.push('verify_malformed')
      else remaining.push(...pg.resources)
    }
    if (pages.hasTruncatedCursor) errors.push('pagination_limit_exceeded')
    return {
      ok: remaining.length === 0 && errors.length === 0,
      remainingAssets: remaining.length,
      errors,
    }
  }

  // Case A: destroy returns application-level error `{ result: 'error' }` even with HTTP 200 -> MUST fail!
  const appErrRes = simulatePaginatedVerify(
    Object.assign([{ ok: true, resources: [{ public_id: `ksa/projects/${projId}/draft/1` }] }], { postDeletePages: [{ ok: true, resources: [] }] }),
    'error'
  )
  assert.equal(appErrRes.ok, false)

  // Case B: destroy succeeded, but post-delete re-list finds stray late upload -> MUST fail & NOT delete DB row!
  const strayRes = simulatePaginatedVerify(
    Object.assign([{ ok: true, resources: [] }], { postDeletePages: [{ ok: true, resources: [{ public_id: `ksa/projects/${projId}/draft/stray` }] }] }),
    'ok'
  )
  assert.equal(strayRes.ok, false)
  assert.equal(strayRes.remainingAssets, 1)

  // Case C: pagination cursor truncated -> MUST fail!
  const truncRes = simulatePaginatedVerify(
    Object.assign([{ ok: true, resources: [] }], { postDeletePages: [{ ok: true, resources: [] }], hasTruncatedCursor: true }),
    'ok'
  )
  assert.equal(truncRes.ok, false)

  // Case D: clean paginated 2-page destroy + 0 remaining post-delete -> passes!
  const cleanRes = simulatePaginatedVerify(
    Object.assign(
      [{ ok: true, resources: [{ public_id: `ksa/projects/${projId}/draft/1` }] }, { ok: true, resources: [{ public_id: `ksa/projects/${projId}/draft/2` }] }],
      { postDeletePages: [{ ok: true, resources: [] }] }
    ),
    'ok'
  )
  assert.equal(cleanRes.ok, true)
})

// SEC-04 Behavioral Exclusive Per-Tombstone Claiming, Stale Fencing & 5-Min Minimum Interval
await runCase('SEC-BEH-03_CLAIM_SKIP_LOCKED_AND_INTERVAL', async () => {
  let clock = 1700004000000 // > max_sig_expires
  const tomb = {
    project_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    status: 'pending_reconcile',
    max_signature_expires_at: 1700003600000,
    settlement_after_at: 1700003600000 + 900000, // +15m grace
    zero_inventory_passes: 0,
    last_zero_pass_at: null,
    next_retry_at: 1700003900000,
    reconcile_worker_id: null,
    reconcile_lease_expires_at: null,
    retry_count: 0,
  }

  const claim = (workerId, force = false) => {
    if (!['pending_reconcile', 'reconcile_failed'].includes(tomb.status)) return []
    if (!force && tomb.next_retry_at > clock) return []
    if (tomb.reconcile_lease_expires_at !== null && tomb.reconcile_lease_expires_at > clock) return []
    tomb.reconcile_worker_id = workerId
    tomb.reconcile_lease_expires_at = clock + 90000
    return [tomb]
  }

  const settle = (workerId, zeroVerified) => {
    if (tomb.reconcile_worker_id !== workerId || !tomb.reconcile_lease_expires_at || tomb.reconcile_lease_expires_at <= clock) {
      return { fenced: true, sqlstate: '40001' }
    }
    if (!zeroVerified) {
      tomb.zero_inventory_passes = 0
      tomb.last_zero_pass_at = null
      tomb.retry_count += 1
      tomb.reconcile_worker_id = null
      tomb.reconcile_lease_expires_at = null
      return { settled: false, passes: 0 }
    }
    if (tomb.last_zero_pass_at !== null && clock < tomb.last_zero_pass_at + 300000) {
      tomb.reconcile_worker_id = null
      tomb.reconcile_lease_expires_at = null
      return { settled: false, minimumSweepIntervalEnforced: true, passes: tomb.zero_inventory_passes }
    }
    tomb.zero_inventory_passes += 1
    tomb.last_zero_pass_at = clock
    tomb.reconcile_worker_id = null
    tomb.reconcile_lease_expires_at = null
    if (tomb.zero_inventory_passes >= 2 && clock >= tomb.settlement_after_at) {
      tomb.status = 'cleaned'
      return { settled: true, passes: tomb.zero_inventory_passes }
    }
    return { settled: false, passes: tomb.zero_inventory_passes }
  }

  // Worker A claims; concurrent Worker B cannot claim!
  assert.equal(claim('worker-A').length, 1)
  assert.equal(claim('worker-B').length, 0)

  // Stale/wrong Worker B is fenced with 40001
  assert.deepEqual(settle('worker-B', true), { fenced: true, sqlstate: '40001' })

  // Worker A completes Pass 1
  assert.deepEqual(settle('worker-A', true), { settled: false, passes: 1 })

  // Advance past 15m grace, try back-to-back sweep inside 5m interval -> MUST stay unsettled!
  clock += 120000 // +2 mins (still < 5m)
  tomb.settlement_after_at = clock - 1000
  assert.equal(claim('worker-B', true).length, 1)
  assert.deepEqual(settle('worker-B', true), { settled: false, minimumSweepIntervalEnforced: true, passes: 1 })

  // Advance >5m after Pass 1 -> Pass 2 settles cleanly to 'cleaned'!
  clock += 240000 // total +6m since Pass 1
  assert.equal(claim('worker-B', false).length, 1)
  assert.deepEqual(settle('worker-B', true), { settled: true, passes: 2 })
  assert.equal(tomb.status, 'cleaned')
})

// SEC-05 Behavioral Maintenance Gate & Overwrite=false Upload Contract Consistency
await runCase('SEC-BEH-04_MAINTENANCE_GATE_AND_OVERWRITE_FALSE', async () => {
  const mediaSvcSrc = fs.readFileSync('D:/KSA-Associates/frontend/src/services/adminMediaService.js', 'utf8')
  const e2eSrc = fs.readFileSync('D:/KSA-Associates/db-verification/verify_phase12_5_e2e.mjs', 'utf8')
  const accSrc = fs.readFileSync('D:/KSA-Associates/db-verification/verify_phase12_6_acceptance.mjs', 'utf8')

  assert.match(sharedSrc, /checkMutationMaintenanceGate/)
  assert.match(signSrc, /checkMutationMaintenanceGate\(\)/)
  assert.match(verifyEdgeSrc, /checkMutationMaintenanceGate\(\)/)
  assert.match(deleteEdgeSrc, /checkMutationMaintenanceGate\(\)/)

  // Signed overwrite: 'false' MUST match every upload client's FormData append
  assert.match(signSrc, /overwrite:\s*'false'/)
  assert.match(mediaSvcSrc, /form\.append\('overwrite',\s*String\(signedPayload\.overwrite\)\)/)
  assert.match(e2eSrc, /form\.append\('overwrite',\s*String\(signed\.overwrite\)\)/)
  assert.match(accSrc, /form\.append\('overwrite',\s*String\(signed\.overwrite\)\)/)
})

// SEC-06 Behavioral Runtime SQL Correctness (no current_user inside SECURITY DEFINER, net.http_post)
await runCase('SEC-BEH-05_RUNTIME_SQL_SYNTAX_FIXES', async () => {
  const cronSql = fs.readFileSync('D:/KSA-Associates/frontend/supabase/manual/setup_tombstone_reconcile_cron.sql', 'utf8')
  assert.doesNotMatch(mig006, /pg_catalog\.current_user\s*=\s*'postgres'/i)
  assert.match(mig006, /public\._is_trusted_service_caller\(\)/)
  assert.doesNotMatch(cronSql, /extensions\.net_http_post/i)
  assert.match(cronSql, /net\.http_post\(/i)
  assert.match(verify006Sql, /SET LOCAL ROLE service_role/)
})

// SEC-07 Trusted Publication Finalization & Edge Service-Client Migration
await runCase('SEC-BEH-06_TRUSTED_PUBLICATION_FINALIZATION', async () => {
  assert.match(
    mig006,
    /DROP FUNCTION IF EXISTS public\.complete_project_publication_op\(uuid, uuid, text, text, text, bigint, jsonb, jsonb, jsonb, text\);/
  )
  assert.match(
    mig006,
    /REVOKE ALL ON FUNCTION public\.complete_project_publication_op\(uuid, uuid, text, text, text, bigint, jsonb, jsonb, jsonb, text, uuid\) FROM PUBLIC, anon, authenticated;/
  )
  assert.match(
    mig006,
    /GRANT EXECUTE ON FUNCTION public\.complete_project_publication_op\(uuid, uuid, text, text, text, bigint, jsonb, jsonb, jsonb, text, uuid\) TO service_role;/
  )
  assert.match(mig006, /Publication generation cannot regress/)
  assert.match(mig006, /Immutable cloudinary_asset_id mismatch during publication finalization/)

  // Edge Functions perform completion via trusted serviceClient RPCs (SEC-07 + SEC-16 + SEC-17a fail-closed 503)
  assert.match(verifyEdgeSrc, /auth\.serviceClient!\.rpc\(\s*'complete_project_publication_op'/)
  assert.match(verifyEdgeSrc, /p_admin_user_id:\s*auth\.user\.id/)
  assert.match(verifyEdgeSrc, /auth\.serviceClient\.rpc\('finalize_project_upload_registration'/)
  assert.match(deleteEdgeSrc, /if \(action === 'delete_media'\)[\s\S]*503/)
  assert.match(mig006, /GRANT EXECUTE ON FUNCTION public\.complete_media_deletion_op\(uuid,uuid,uuid,uuid,jsonb\) TO service_role;/)

  // Rollback restores 10-arg 004 signature cleanly
  const rollback006Sql = fs.readFileSync(
    'D:/KSA-Associates/frontend/supabase/rollbacks/006_lease_clock_and_deletion_authority_rollback.sql',
    'utf8'
  )
  assert.match(
    rollback006Sql,
    /GRANT EXECUTE ON FUNCTION public\.complete_project_publication_op\(uuid, uuid, text, text, text, bigint, jsonb, jsonb, jsonb, text\) TO authenticated;/
  )
})

// SEC-08 Direct Client Workflow/Media Column Bypass Guard Simulation
await runCase('SEC-BEH-07_DIRECT_CLIENT_BYPASS_GUARD_SIMULATION', async () => {
  assert.match(mig006, /BEFORE INSERT OR UPDATE ON public\.projects/)
  assert.match(mig006, /BEFORE INSERT OR UPDATE OR DELETE ON public\.project_media/)
  assert.match(mig006, /CREATE TABLE IF NOT EXISTS public\.internal_workflow_tx_tokens/)

  const guardDirectProjectWrite = ({ op, isTrusted, hasToken, paused, oldRow, newRow }) => {
    if (paused && !isTrusted) return { ok: false, sqlstate: '55000' }
    if (isTrusted || hasToken) return { ok: true }
    if (op === 'INSERT') {
      if (
        newRow.publication_status !== 'Draft' ||
        (newRow.publication_generation ?? 0) !== 0 ||
        JSON.stringify(newRow.cover_image ?? {}) !== '{}' ||
        newRow.active_publication_op_id !== null ||
        newRow.active_publication_state !== 'idle'
      ) {
        return { ok: false, sqlstate: '42501' }
      }
      return { ok: true }
    }
    const protectedCols = [
      'publication_status',
      'publication_generation',
      'cover_image',
      'active_publication_op_id',
      'active_publication_state',
      'active_publication_expires_at',
    ]
    for (const col of protectedCols) {
      if (JSON.stringify(newRow[col]) !== JSON.stringify(oldRow[col])) {
        return { ok: false, sqlstate: '42501', blockedCol: col }
      }
    }
    return { ok: true }
  }

  const baseProj = {
    publication_status: 'Draft',
    publication_generation: 0,
    cover_image: {},
    active_publication_op_id: null,
    active_publication_state: 'idle',
    active_publication_expires_at: null,
    title: 'Original',
  }

  assert.equal(guardDirectProjectWrite({ op: 'INSERT', isTrusted: false, hasToken: false, paused: false, newRow: { ...baseProj, publication_status: 'Published' } }).sqlstate, '42501')
  assert.equal(guardDirectProjectWrite({ op: 'UPDATE', isTrusted: false, hasToken: false, paused: false, oldRow: baseProj, newRow: { ...baseProj, publication_status: 'Published' } }).sqlstate, '42501')
  assert.equal(guardDirectProjectWrite({ op: 'UPDATE', isTrusted: false, hasToken: false, paused: false, oldRow: baseProj, newRow: { ...baseProj, cover_image: { url: 'evil' } } }).sqlstate, '42501')
  assert.equal(guardDirectProjectWrite({ op: 'UPDATE', isTrusted: false, hasToken: false, paused: false, oldRow: baseProj, newRow: { ...baseProj, title: 'Editorial Title Update' } }).ok, true)
  assert.equal(guardDirectProjectWrite({ op: 'UPDATE', isTrusted: false, hasToken: false, paused: true, oldRow: baseProj, newRow: { ...baseProj, title: 'Paused Edit' } }).sqlstate, '55000')
})

// SEC-09 & SEC-10 Maintenance Deploy Artifacts + Safe CONC-01A Abort
await runCase('SEC-BEH-08_MAINTENANCE_DEPLOY_AND_SAFE_TEST_ABORT', async () => {
  for (const fn of ['cloudinary-sign-upload', 'cloudinary-verify-asset', 'cloudinary-delete-asset']) {
    const stubSrc = fs.readFileSync(`D:/KSA-Associates/frontend/supabase/maintenance/${fn}/index.ts`, 'utf8')
    assert.match(stubSrc, /status:\s*503/)
    assert.match(stubSrc, /Cache-Control':\s*'no-store'/)
    assert.match(stubSrc, /maintenance:\s*true/)
  }
  const accSrc = fs.readFileSync('D:/KSA-Associates/db-verification/verify_phase12_6_acceptance.mjs', 'utf8')
  assert.match(accSrc, /abort_unstarted_project_publication_op/)
  assert.match(mig006, /CREATE OR REPLACE FUNCTION public\.abort_unstarted_project_publication_op/)
  assert.match(mig006, /GRANT EXECUTE ON FUNCTION public\.set_cms_mutation_maintenance\(boolean, text\) TO service_role;/)
})

// Task 4 Isolated Staging Python Verifier Contract & Production Safety Guard
await runCase('SEC-BEH-09_STAGING_HARNESS_PRODUCTION_REFUSAL', async () => {
  const stgPy = fs.readFileSync('D:/KSA-Associates/db-verification/verify_phase12_6_staging.py', 'utf8')
  assert.match(stgPy, /FORBIDDEN_PRODUCTION_REFS = \("vztdgecraxzzlkadboxy",\)/)
  assert.match(stgPy, /confirm != "ISOLATED_STAGING"/)
  assert.match(stgPy, /sslmode.*verify-full/)
  assert.match(stgPy, /STG-03_TWO_SESSION_CLOCK_EXPIRY/)
  assert.match(stgPy, /STG-05_DELETION_AND_TWO_SESSION_TOMBSTONE_CLAIM/)
})

// SEC-17a (I1): Exclusive Individual Media Deletion Authority Contract & Cross-Op Guards
await runCase('SEC-17A_MEDIA_DELETION_AUTHORITY_AND_GUARDS', async () => {
  assert.match(mig006, /CREATE TABLE IF NOT EXISTS public\.media_deletion_ops/)
  assert.match(mig006, /uq_media_deletion_active_per_project[\s\S]*WHERE status IN \('in_progress', 'recovery_required'\)/)
  assert.match(mig006, /GRANT EXECUTE ON FUNCTION public\.acquire_media_deletion_op\(uuid,uuid,uuid,uuid,integer\) TO service_role;/)
  assert.match(mig006, /GRANT EXECUTE ON FUNCTION public\.authorize_media_deletion_destroy\(uuid,uuid,uuid,uuid\) TO service_role;/)
  assert.match(mig006, /GRANT EXECUTE ON FUNCTION public\.complete_media_deletion_op\(uuid,uuid,uuid,uuid,jsonb\) TO service_role;/)
  assert.match(mig006, /GRANT EXECUTE ON FUNCTION public\.mark_media_deletion_recovery_required\(uuid,uuid,uuid,uuid,text\) TO service_role;/)
  assert.match(mig006, /external_destroy_authorized_at IS NOT NULL THEN 'recovery_required'/)
  assert.match(mig006, /Asset is shared or referenced by another media record; deletion blocked\./)
  // Cross-op blocking in trigger & workflow RPCs
  assert.match(mig006, /Media mutations are blocked during active or unresolved individual media deletion\./)
  assert.match(mig006, /media_deletion_active_or_recovery_required/)
  assert.match(mig006, /Cover changes are blocked during active or unresolved individual media deletion\./)
  assert.match(mig006, /Gallery reordering is blocked during active or unresolved individual media deletion\./)
  // delete_media remains fail-closed HTTP 503
  assert.match(deleteEdgeSrc, /if \(action === 'delete_media'\)[\s\S]*503/)
  // Rollback symmetry
  assert.match(rollback006, /DROP TABLE IF EXISTS public\.media_deletion_ops;/)
  assert.match(rollback006, /unresolved_media_deletions/)
})

// SEC-17c (I2): Controlled Interrupted Upload Registration Recovery Contract & Guards
await runCase('SEC-17C_REGISTRATION_RECOVERY_AUTHORITY_AND_OUTCOMES', async () => {
  assert.match(mig006, /recovery_operation_id uuid/)
  assert.match(mig006, /recovery_lease_expires_at timestamptz/)
  assert.match(mig006, /recovery_attempts integer NOT NULL DEFAULT 0/)
  assert.match(mig006, /'matched_completed',[\s\S]*'identity_mismatch',[\s\S]*'asset_not_found',[\s\S]*'uncertain',[\s\S]*'already_registered'/)
  assert.match(mig006, /GRANT EXECUTE ON FUNCTION public\.acquire_project_upload_registration_recovery\(uuid,uuid,uuid,uuid,integer\) TO service_role;/)
  assert.match(mig006, /GRANT EXECUTE ON FUNCTION public\.complete_project_upload_registration_recovery\(uuid,uuid,uuid,uuid,text,jsonb,boolean,text\) TO service_role;/)
  assert.match(mig006, /Recovery authority token is stale, expired, or invalid\./)
  assert.match(mig006, /Non-completing outcomes MUST preserve status = 'recovery_required'/)
  // Edge helper wired without exposing HTTP route prematurely
  assert.match(verifyEdgeSrc, /export async function recoverFencedUploadRegistrationInternal/)
  assert.match(verifyEdgeSrc, /Never destroy assets or release recovery authority in a finally block\./)
  assert.match(verifyEdgeSrc, /if \(action === 'reconcile_project'\)[\s\S]*503/)
  // Rollback symmetry
  assert.match(rollback006, /unresolved_registrations/)
  assert.match(rollback006, /DROP FUNCTION IF EXISTS public\.complete_project_upload_registration_recovery/)
  assert.match(rollback006, /DROP FUNCTION IF EXISTS public\.acquire_project_upload_registration_recovery/)
})

// SEC-17c (I2): Behavioral simulation of all 5 recovery outcomes + stale fencing + cross-op conflicts
await runCase('SEC-17C_REGISTRATION_RECOVERY_STATE_MACHINE_SIM', async () => {
  const simulateRecovery = () => {
    let auth = {
      status: 'recovery_required',
      regOpId: 'reg-fenced-1',
      adminId: 'admin-1',
      assetId: 'asset-abc',
      version: 100,
      publicId: 'ksa/projects/p1/draft/u1',
      recoveryOpId: null,
      recoveryExpiresAt: 0,
      registeredMediaId: null,
      outcome: null,
    }
    let projectBusy = false
    let mediaDeleteActive = false
    let mediaRows = []

    const acquire = ({ opId, adminId, now = 1000, ttl = 90 }) => {
      if (adminId !== auth.adminId) return { errorCode: '42501' }
      if (projectBusy || mediaDeleteActive) return { acquired: false, conflict: true, reason: 'conflicting_project_operation_active' }
      if (auth.status === 'registered' && auth.registeredMediaId) return { acquired: false, alreadyCompleted: true }
      if (auth.status !== 'recovery_required' || auth.regOpId !== opId) return { errorCode: '40001' }
      if (auth.recoveryOpId && auth.recoveryExpiresAt > now) return { acquired: false, conflict: true, reason: 'recovery_already_in_progress' }
      auth.recoveryOpId = `rec-${now}`
      auth.recoveryExpiresAt = now + ttl
      return { acquired: true, recoveryOpId: auth.recoveryOpId }
    }

    const complete = ({ recOpId, adminId, outcome, media, now = 1010 }) => {
      if (adminId !== auth.adminId) return { errorCode: '42501' }
      if (auth.status === 'registered' && (outcome === 'matched_completed' || outcome === 'already_registered')) {
        return { ok: true, idempotentReplay: true, outcome: 'already_registered' }
      }
      if (auth.status !== 'recovery_required' || auth.recoveryOpId !== recOpId || auth.recoveryExpiresAt <= now) {
        return { errorCode: '40001' }
      }
      if (projectBusy || mediaDeleteActive) return { errorCode: '40001' }
      if (outcome === 'identity_mismatch' || outcome === 'asset_not_found' || outcome === 'uncertain') {
        auth.outcome = outcome
        auth.recoveryOpId = null
        auth.recoveryExpiresAt = 0
        return { ok: false, resolved: false, outcome, registrationStatus: 'recovery_required', projectLockRetained: true }
      }
      if (outcome === 'matched_completed') {
        if (!media || media.assetId !== auth.assetId || media.version !== auth.version || media.publicId !== auth.publicId) {
          return { errorCode: '22023' }
        }
        const row = { id: 'm1', ...media }
        mediaRows.push(row)
        auth.status = 'registered'
        auth.registeredMediaId = row.id
        auth.outcome = 'matched_completed'
        auth.recoveryOpId = null
        auth.recoveryExpiresAt = 0
        return { ok: true, resolved: true, outcome: 'matched_completed', media: row }
      }
      return { errorCode: '22023' }
    }

    return { acquire, complete, getAuth: () => auth, setBusy: (v) => { projectBusy = v }, setDel: (v) => { mediaDeleteActive = v }, getMedia: () => mediaRows }
  }

  const s = simulateRecovery()
  // Unauthorized admin rejected
  assert.equal(s.acquire({ opId: 'reg-fenced-1', adminId: 'admin-2' }).errorCode, '42501')
  // Wrong/stale registration op ID rejected
  assert.equal(s.acquire({ opId: 'reg-old', adminId: 'admin-1' }).errorCode, '40001')
  // Active media deletion blocks recovery
  s.setDel(true)
  assert.equal(s.acquire({ opId: 'reg-fenced-1', adminId: 'admin-1' }).conflict, true)
  s.setDel(false)
  // Valid acquire + duplicate rejection
  const r1 = s.acquire({ opId: 'reg-fenced-1', adminId: 'admin-1', now: 1000 })
  assert.equal(r1.acquired, true)
  assert.equal(s.acquire({ opId: 'reg-fenced-1', adminId: 'admin-1', now: 1010 }).reason, 'recovery_already_in_progress')
  // Uncertain outcome retains recovery_required & project lock
  const u1 = s.complete({ recOpId: r1.recoveryOpId, adminId: 'admin-1', outcome: 'uncertain', now: 1020 })
  assert.equal(u1.registrationStatus, 'recovery_required')
  assert.equal(u1.projectLockRetained, true)
  // Re-acquire after uncertain + asset_not_found retains lock
  const r2 = s.acquire({ opId: 'reg-fenced-1', adminId: 'admin-1', now: 1030 })
  assert.equal(s.complete({ recOpId: r2.recoveryOpId, adminId: 'admin-1', outcome: 'asset_not_found', now: 1040 }).registrationStatus, 'recovery_required')
  // Stale recovery token rejected
  const r3 = s.acquire({ opId: 'reg-fenced-1', adminId: 'admin-1', now: 1050 })
  assert.equal(s.complete({ recOpId: r2.recoveryOpId, adminId: 'admin-1', outcome: 'matched_completed', now: 1060 }).errorCode, '40001')
  // Identity mismatch rejected (asset ID, version, public ID)
  assert.equal(s.complete({ recOpId: r3.recoveryOpId, adminId: 'admin-1', outcome: 'matched_completed', media: { assetId: 'EVIL', version: 100, publicId: 'ksa/projects/p1/draft/u1' }, now: 1060 }).errorCode, '22023')
  assert.equal(s.complete({ recOpId: r3.recoveryOpId, adminId: 'admin-1', outcome: 'matched_completed', media: { assetId: 'asset-abc', version: 999, publicId: 'ksa/projects/p1/draft/u1' }, now: 1060 }).errorCode, '22023')
  // Expired lease rejected
  assert.equal(s.complete({ recOpId: r3.recoveryOpId, adminId: 'admin-1', outcome: 'matched_completed', media: { assetId: 'asset-abc', version: 100, publicId: 'ksa/projects/p1/draft/u1' }, now: 2000 }).errorCode, '40001')
  // Re-acquire after expiry + matching asset completion + idempotent replay
  const r4 = s.acquire({ opId: 'reg-fenced-1', adminId: 'admin-1', now: 2010 })
  const c1 = s.complete({ recOpId: r4.recoveryOpId, adminId: 'admin-1', outcome: 'matched_completed', media: { assetId: 'asset-abc', version: 100, publicId: 'ksa/projects/p1/draft/u1' }, now: 2020 })
  assert.equal(c1.ok, true)
  assert.equal(s.getMedia().length, 1)
  assert.equal(s.complete({ recOpId: r4.recoveryOpId, adminId: 'admin-1', outcome: 'already_registered', now: 2030 }).idempotentReplay, true)
})

// SEC-17b (I3): Media deletion recovery & cancellation contract + behavioral simulation
await runCase('SEC-17B_MEDIA_DELETION_RECOVERY_AUTHORITY_AND_GUARDS', async () => {
  assert.match(mig006, /GRANT EXECUTE ON FUNCTION public\.cancel_expired_unauthorized_media_deletion_op\(uuid,uuid,uuid,uuid,text\) TO service_role;/)
  assert.match(mig006, /GRANT EXECUTE ON FUNCTION public\.acquire_media_deletion_recovery_op\(uuid,uuid,uuid,uuid,integer\) TO service_role;/)
  assert.match(mig006, /GRANT EXECUTE ON FUNCTION public\.complete_media_deletion_recovery_op\(uuid,uuid,uuid,uuid,uuid,text,jsonb,text\) TO service_role;/)
  assert.match(mig006, /External destroy was authorized; controlled recovery is required\./)
  assert.match(mig006, /Per-variant destruction verification evidence is required\./)
  assert.match(mig006, /Verified per-variant absence evidence is required\./)
  assert.match(mig006, /Media row identity changed; replacement preserved\./)
  assert.match(mig006, /Project workflow\/cover updates are blocked during active or unresolved individual media deletion\./)
  assert.match(verifyEdgeSrc, /export async function recoverMediaDeletionOpInternal/)
  assert.match(rollback006, /DROP FUNCTION IF EXISTS public\.complete_media_deletion_recovery_op/)
  assert.match(rollback006, /DROP FUNCTION IF EXISTS public\.acquire_media_deletion_recovery_op/)
  assert.match(rollback006, /DROP FUNCTION IF EXISTS public\.cancel_expired_unauthorized_media_deletion_op/)
})

// SEC-17d (I4): Retired asset cleanup authority & eligibility simulation
await runCase('SEC-17D_RETIRED_ASSET_CLEANUP_AUTHORITY_AND_GUARDS', async () => {
  assert.match(mig006, /CREATE TABLE IF NOT EXISTS public\.retired_asset_cleanup_ops/)
  assert.match(mig006, /uq_retired_asset_cleanup_active_public_id/)
  assert.match(mig006, /uq_retired_asset_cleanup_active_asset_id/)
  assert.match(mig006, /GRANT EXECUTE ON FUNCTION public\.acquire_retired_asset_cleanup_op\(uuid,uuid,uuid,text,text,text,text,bigint,uuid,integer\) TO service_role;/)
  assert.match(mig006, /GRANT EXECUTE ON FUNCTION public\.complete_retired_asset_cleanup_op\(uuid,uuid,uuid,text,jsonb,text\) TO service_role;/)
  assert.match(mig006, /Asset is actively referenced by project_media; cleanup blocked\./)
  assert.match(mig006, /Asset is actively referenced by a cover image; cleanup blocked\./)
  assert.match(mig006, /Outstanding upload authorization overlaps retired asset identity\./)
  assert.match(mig006, /Cannot cancel retired cleanup after external destroy authorization\./)
  assert.match(verifyEdgeSrc, /export async function cleanupRetiredAssetInternal/)
  assert.match(rollback006, /unresolved_retired_cleanups/)
  assert.match(rollback006, /DROP TABLE IF EXISTS public\.retired_asset_cleanup_ops;/)
  // Fail-closed 503 guards remain active
  assert.match(deleteEdgeSrc, /if \(action === 'delete_media'\)[\s\S]*503/)
  assert.match(verifyEdgeSrc, /if \(action === 'reconcile_project'\)[\s\S]*503/)
})

// I5 (SEC-10/11): Controlled publication & unpublication recovery contract + state machine simulation
await runCase('SEC-10_11_I5_PUBLICATION_RECOVERY_CONTRACT_AND_SIM', async () => {
  assert.match(mig006, /GRANT EXECUTE ON FUNCTION public\.cancel_expired_unstarted_project_publication_op\(uuid,uuid,uuid,text\) TO service_role;/)
  assert.match(mig006, /GRANT EXECUTE ON FUNCTION public\.acquire_project_publication_recovery_op\(uuid,uuid,uuid,integer\) TO service_role;/)
  assert.match(mig006, /GRANT EXECUTE ON FUNCTION public\.complete_project_publication_recovery_op\(uuid,uuid,uuid,uuid,text,text,bigint,jsonb,jsonb,text\) TO service_role;/)
  assert.match(mig006, /External publication mutation was authorized; controlled recovery is required\./)
  assert.match(mig006, /Publication generation cannot regress during recovery\./)
  assert.match(mig006, /Verified per-asset evidence is required for publication recovery completion\./)
  assert.match(verifyEdgeSrc, /export async function recoverPublicationOpInternal/)
  assert.match(rollback006, /unresolved_pub_recoveries/)
  assert.match(rollback006, /DROP FUNCTION IF EXISTS public\.complete_project_publication_recovery_op/)
  assert.match(rollback006, /DROP FUNCTION IF EXISTS public\.acquire_project_publication_recovery_op/)
  assert.match(rollback006, /DROP FUNCTION IF EXISTS public\.cancel_expired_unstarted_project_publication_op/)
  // Legacy unsafe abort RPC remains disabled
  assert.match(mig006, /Legacy publication abort is disabled; verified recovery is required\./)

  // State machine simulation
  const sim = {
    status: 'in_progress',
    authorizedAt: null,
    lockExpiresAt: 100,
    generation: 2,
    recoveryOpId: null,
    recoveryExpiresAt: 0,
    projectState: 'publishing',
    cancel(now) {
      if (this.authorizedAt) return '40001'
      if (this.lockExpiresAt > now) return '40001'
      this.status = 'failed'
      this.projectState = 'idle'
      return 'cancelled_unstarted'
    },
    acquireRecovery(now, ttl = 90) {
      if (!this.authorizedAt) return '40001'
      if (this.status === 'in_progress' && this.lockExpiresAt > now) return 'conflict'
      if (this.recoveryOpId && this.recoveryExpiresAt > now) return 'recovery_already_in_progress'
      this.recoveryOpId = `pub-rec-${now}`
      this.recoveryExpiresAt = now + ttl
      this.projectState = 'recovery_required'
      return this.recoveryOpId
    },
    completeRecovery(recId, outcome, newGen, checkedAssets, now) {
      if (this.recoveryOpId !== recId || this.recoveryExpiresAt <= now) return '40001'
      if (outcome === 'partial_transition' || outcome === 'missing_asset' || outcome === 'identity_mismatch' || outcome === 'uncertain') {
        this.recoveryOpId = null
        this.recoveryExpiresAt = 0
        this.projectState = 'recovery_required'
        return 'recovery_required'
      }
      if (!checkedAssets?.length || newGen < this.generation) return '22023'
      this.status = 'completed'
      this.generation = newGen
      this.recoveryOpId = null
      this.projectState = outcome === 'fully_published' ? 'published' : 'idle'
      return this.projectState
    },
  }
  assert.equal(sim.cancel(50), '40001') // unexpired
  sim.authorizedAt = 80
  assert.equal(sim.cancel(200), '40001') // authorized — MUST block cancel
  assert.equal(sim.acquireRecovery(90), 'conflict') // active lease
  const r1 = sim.acquireRecovery(200)
  assert.equal(sim.acquireRecovery(210), 'recovery_already_in_progress')
  assert.equal(sim.completeRecovery(r1, 'partial_transition', 3, ['a1'], 220), 'recovery_required')
  const r2 = sim.acquireRecovery(230)
  assert.equal(sim.completeRecovery(r1, 'fully_published', 3, ['a1'], 240), '40001') // stale token
  assert.equal(sim.completeRecovery(r2, 'fully_published', 1, ['a1'], 240), '22023') // generation regress
  assert.equal(sim.completeRecovery(r2, 'fully_published', 3, ['a1'], 240), 'published')
})

const passedCount = results.filter((r) => r.passed).length
console.log(`\nLease & Deletion Security Mock Suite: ${passedCount}/${results.length} passed.`)
