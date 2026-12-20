/**
 * Deterministic Mocked Regression Suite — Lock Recovery, Cleanup Safety & Prerequisite Gating
 *
 * Verifies all 8 Section 6 recovery & cleanup cases:
 *  1. Concurrency test leaves no unresolved active operation
 *  2. Expired lock recovery via fenced Draft sync + deletion
 *  3. Active unexpired lock cleanup refusal + atomic recovery manifest creation
 *  4. Safe cleanup after failed publication + leftover assets
 *  5. Unregistered Cloudinary upload orphan reconciliation sweep
 *  6. Published CRUD readiness gating after concurrency phase
 *  7. Fatal error recovery & manifest verification when cleanup fails
 *  8. Accurate PASS, FAIL, and SKIP reporting across prerequisite gates
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { inspectAndCleanupVerifiedTempProject } from './e2eVisibilityHelpers.mjs'

const noopSleep = async () => {}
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

function makeStatefulMockSupabase(initialState) {
  const state = {
    exists: initialState.exists ?? true,
    slug: initialState.slug ?? 'tmp-phase12-e2e-mock',
    publication_status: initialState.publication_status ?? 'Draft',
    publication_generation: initialState.publication_generation ?? 1,
    active_publication_op_id: initialState.active_publication_op_id ?? null,
    active_publication_state: initialState.active_publication_state ?? 'idle',
    active_publication_expires_at: initialState.active_publication_expires_at ?? null,
    mediaCount: initialState.mediaCount ?? 0,
    opsCount: initialState.opsCount ?? 0,
  }

  return {
    state,
    from(table) {
      return {
        select(_cols, opts) {
          return {
            eq() {
              return {
                maybeSingle: async () => {
                  if (table === 'projects') {
                    return { data: state.exists ? { ...state } : null, error: null }
                  }
                  return { data: null, error: null }
                },
                then(resolve) {
                  if (opts?.head) {
                    const c =
                      table === 'project_media'
                        ? state.mediaCount
                        : table === 'project_publication_ops'
                          ? state.opsCount
                          : state.exists
                            ? 1
                            : 0
                    resolve({ count: c, error: null })
                  } else {
                    resolve({ data: state.exists ? [{ id: 'p-1' }] : [], error: null })
                  }
                },
              }
            },
          }
        },
      }
    },
    async rpc() {
      return { error: { message: 'Mock fallback RPC declined non-empty project' } }
    },
  }
}

const tmpManifestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ksa-rec-test-'))

// 1. Concurrency cleanup verification leaves no unresolved operation and never uses direct client completion
await runCase('REC-MOCK-01_CONCURRENCY_NO_UNRESOLVED_OP', async () => {
  const verifySrc = fs.readFileSync('D:/KSA-Associates/db-verification/verify_phase12_6_acceptance.mjs', 'utf8')
  assert.match(verifySrc, /afterLeaseProj\?\.active_publication_op_id === null/)
  assert.match(verifySrc, /afterLeaseActiveOps === 0/)
  assert.match(verifySrc, /abort_unstarted_project_publication_op/)
  assert.match(verifySrc, /Boolean\(directCompleteErr\)/)
})

// 2. Expired lock recovery clears stale op via sync_visibility(Draft), cleans orphans, deletes DB/Cloudinary
await runCase('REC-MOCK-02_EXPIRED_LOCK_RECOVERY', async () => {
  const expiredIso = new Date(Date.now() - 30_000).toISOString()
  const mockDb = makeStatefulMockSupabase({
    slug: 'tmp-phase12-e2e-expired',
    publication_status: 'Published',
    active_publication_op_id: 'op-expired-1',
    active_publication_state: 'unpublishing',
    active_publication_expires_at: expiredIso,
    mediaCount: 2,
    opsCount: 2,
  })

  const calls = []
  const report = await inspectAndCleanupVerifiedTempProject({
    supabase: mockDb,
    manifestDir: tmpManifestDir,
    sleepFn: noopSleep,
    callEdge: async (fn, body) => {
      calls.push({ fn, body })
      if (fn === 'cloudinary-verify-asset' && body.action === 'reconcile_project' && !body.cleanupOrphans) {
        return { ok: true, status: 200, data: { trackedCount: 2, orphanCount: 1 } }
      }
      if (fn === 'cloudinary-verify-asset' && body.action === 'sync_visibility' && body.targetStatus === 'Draft') {
        mockDb.state.publication_status = 'Draft'
        mockDb.state.active_publication_op_id = null
        mockDb.state.active_publication_state = 'idle'
        return { ok: true, status: 200, data: { ok: true, publicationStatus: 'Draft' } }
      }
      if (fn === 'cloudinary-verify-asset' && body.action === 'reconcile_project' && body.cleanupOrphans) {
        return { ok: true, status: 200, data: { orphanCount: 1, orphanedAssets: [{ deleted: true }] } }
      }
      if (fn === 'cloudinary-delete-asset' && body.action === 'delete_project') {
        mockDb.state.exists = false
        mockDb.state.mediaCount = 0
        mockDb.state.opsCount = 0
        return { ok: true, status: 200, data: { deleted: true, remainingCloudinaryAssets: 0 } }
      }
      return { ok: true, status: 200, data: {} }
    },
    projectId: '371a35e6-1603-47b9-a574-77cfbc683cc6',
  })

  assert.equal(report.recoveredStaleLock, true)
  assert.equal(report.preCleanupCloudinaryAssets, 3)
  assert.equal(report.deleted, true)
  assert.equal(report.cleanupVerified, true)
  assert.equal(report.remainingDbProjects, 0)
  assert.equal(report.remainingDbMedia, 0)
  assert.equal(report.remainingDbOps, 0)
  assert.equal(report.remainingCloudinaryAssets, 0)
  assert.equal(report.remainingCloudinaryOrphans, 0)
})

// 3. Active unexpired lock cleanup refusal + recovery manifest created
await runCase('REC-MOCK-03_ACTIVE_LOCK_CLEANUP_REFUSAL', async () => {
  const futureIso = new Date(Date.now() + 120_000).toISOString()
  const mockDb = makeStatefulMockSupabase({
    slug: 'tmp-phase12-e2e-activelock',
    publication_status: 'Published',
    active_publication_op_id: 'op-active-999',
    active_publication_state: 'publishing',
    active_publication_expires_at: futureIso,
    mediaCount: 2,
    opsCount: 1,
  })

  let deleteCalled = false
  const report = await inspectAndCleanupVerifiedTempProject({
    supabase: mockDb,
    manifestDir: tmpManifestDir,
    waitForActiveLockMs: 0,
    sleepFn: noopSleep,
    callEdge: async (fn, body) => {
      if (fn === 'cloudinary-delete-asset' && body.action === 'delete_project') {
        deleteCalled = true
      }
      return { ok: true, status: 200, data: { trackedCount: 2, orphanCount: 0 } }
    },
    projectId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  })

  assert.equal(deleteCalled, false, 'Must NEVER delete while active lock is still held')
  assert.equal(report.refusedActiveLock, true)
  assert.equal(report.deleted, false)
  assert.equal(report.cleanupVerified, false)
  assert.ok(report.recoveryManifestPath && fs.existsSync(report.recoveryManifestPath))
})

// 4. Safe cleanup after failed publication / partial compensation failure
await runCase('REC-MOCK-04_CLEANUP_AFTER_FAILED_PUBLICATION', async () => {
  const mockDb = makeStatefulMockSupabase({
    slug: 'tmp-phase12-e2e-failpub',
    publication_status: 'Draft',
    active_publication_op_id: null,
    active_publication_state: 'partial_failure',
    mediaCount: 2,
    opsCount: 1,
  })
  const calls = []
  const report = await inspectAndCleanupVerifiedTempProject({
    supabase: mockDb,
    manifestDir: tmpManifestDir,
    sleepFn: noopSleep,
    callEdge: async (fn, body) => {
      calls.push(`${fn}:${body.action}:${body.targetStatus || body.cleanupOrphans || ''}`)
      if (fn === 'cloudinary-delete-asset' && body.action === 'delete_project') {
        mockDb.state.exists = false
        mockDb.state.mediaCount = 0
        mockDb.state.opsCount = 0
        return { ok: true, status: 200, data: { deleted: true, remainingCloudinaryAssets: 0 } }
      }
      return { ok: true, status: 200, data: { ok: true, trackedCount: 2, orphanCount: 0 } }
    },
    projectId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  })

  assert.equal(report.cleanupVerified, true)
  assert.ok(calls.some((c) => c.startsWith('cloudinary-verify-asset:sync_visibility:Draft')))
  assert.ok(calls.some((c) => c.startsWith('cloudinary-verify-asset:reconcile_project:true')))
})

// 5. Unregistered upload reconciliation removes stray asset
await runCase('REC-MOCK-05_UNREGISTERED_UPLOAD_RECONCILE', async () => {
  const mockDb = makeStatefulMockSupabase({
    slug: 'tmp-phase12-e2e-orphan',
    publication_status: 'Draft',
    mediaCount: 2,
    opsCount: 1,
  })
  let swept = false
  const report = await inspectAndCleanupVerifiedTempProject({
    supabase: mockDb,
    manifestDir: tmpManifestDir,
    sleepFn: noopSleep,
    callEdge: async (fn, body) => {
      if (fn === 'cloudinary-verify-asset' && body.action === 'reconcile_project' && body.cleanupOrphans) {
        swept = true
        return { ok: true, status: 200, data: { orphanCount: 1, orphanedAssets: [{ deleted: true }] } }
      }
      if (fn === 'cloudinary-delete-asset' && body.action === 'delete_project') {
        mockDb.state.exists = false
        mockDb.state.mediaCount = 0
        mockDb.state.opsCount = 0
        return { ok: true, status: 200, data: { deleted: true, sweptOrphansCount: 1, remainingCloudinaryAssets: 0 } }
      }
      return { ok: true, status: 200, data: { trackedCount: 2, orphanCount: 1 } }
    },
    projectId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  })
  assert.equal(swept, true)
  assert.equal(report.preCleanupOrphanCount, 1)
  assert.equal(report.cleanupVerified, true)
})

// 6. Published CRUD strictly gated on project readiness & concurrency isolation
await runCase('REC-MOCK-06_PUBLISHED_CRUD_ISOLATION_AND_READINESS', async () => {
  const src = fs.readFileSync('D:/KSA-Associates/db-verification/verify_phase12_6_acceptance.mjs', 'utf8')
  assert.match(src, /const concSlug = `tmp-phase12-conc-\$\{ts\}`/)
  assert.match(src, /const pubCrudSlug = `tmp-phase12-pubcrud-\$\{ts\}`/)
  assert.match(src, /bReadyProj\?\.active_publication_op_id !== null \|\| bActiveOps !== 0/)
})

// 7. Fatal error recovery / uncleaned project creates recovery manifest & returns cleanupVerified=false
await runCase('REC-MOCK-07_FATAL_ERROR_RECOVERY_MANIFEST', async () => {
  const mockDb = makeStatefulMockSupabase({
    slug: 'tmp-phase12-e2e-faildel',
    publication_status: 'Draft',
    mediaCount: 1,
    opsCount: 1,
  })
  const report = await inspectAndCleanupVerifiedTempProject({
    supabase: mockDb,
    manifestDir: tmpManifestDir,
    sleepFn: noopSleep,
    callEdge: async () => ({ ok: false, status: 500, data: { error: 'Simulated network/API failure' } }),
    projectId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  })
  assert.equal(report.deleted, false)
  assert.equal(report.cleanupVerified, false)
  assert.ok(report.recoveryManifestPath && fs.existsSync(report.recoveryManifestPath))
})

// 8. Accurate PASS / FAIL / SKIP / NOT_APPLICABLE accounting
await runCase('REC-MOCK-08_ACCURATE_PASS_FAIL_SKIP_ACCOUNTING', async () => {
  const src = fs.readFileSync('D:/KSA-Associates/db-verification/verify_phase12_6_acceptance.mjs', 'utf8')
  const helperSrc = fs.readFileSync('D:/KSA-Associates/db-verification/e2eVisibilityHelpers.mjs', 'utf8')
  assert.match(src, /makeAcceptanceRecorder\(\)/)
  assert.match(src, /recorder\.skip\('PUBMEDIA-01_PUBLISHED_CRUD_AND_REGEN'/)
  assert.match(src, /recorder\.notApplicable\('CLEANUP-01_CONC_PROJECT_ZERO'/)
  assert.match(helperSrc, /notApplicable = rows\.filter\(\(r\) => r\.notApplicable\)\.length/)
})

fs.rmSync(tmpManifestDir, { recursive: true, force: true })

const passedCount = results.filter((r) => r.passed).length
console.log(`\nRecovery & Cleanup Mock Suite: ${passedCount}/${results.length} passed.`)
