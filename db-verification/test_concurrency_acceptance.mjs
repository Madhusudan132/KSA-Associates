/**
 * Deterministic Mocked Regression Suite — Mixed Publication Concurrency & Accounting
 *
 * Covers all 9 Section 5 cases:
 *  1. Mixed requests safely serialized
 *  2. Genuine conflicting active operation rejection
 *  3. Legitimate no-op / idempotent response
 *  4. HTTP 200 with unsuccessful application outcome
 *  5. Invalid overlapping operation ownership / unresolved active op
 *  6. Incorrect final publication state
 *  7. Stale operation rejection
 *  8. Successful lock release
 *  9. Correct PASS, FAIL, SKIP, and NOT_APPLICABLE accounting
 */

import assert from 'node:assert/strict'
import {
  evaluateMixedConcurrencyRace,
  makeAcceptanceRecorder,
} from './e2eVisibilityHelpers.mjs'
import { normalizeVisibilitySyncResponse } from '../frontend/src/lib/visibilitySyncContract.js'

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

const ASSET_MAP = { 'm-1': 'asset-immutable-1' }

// 1. Mixed requests safely serialized (Draft finished first, then Publish G2 finished cleanly)
await runCase('MIX-MOCK-01_SAFELY_SERIALIZED', async () => {
  const res = evaluateMixedConcurrencyRace({
    draftCall: {
      operationId: 'op-draft',
      httpStatus: 200,
      httpOk: true,
      data: { ok: true, publicationStatus: 'Draft', originVerified: true, mediaDeliveryPending: false },
    },
    publishCall: {
      operationId: 'op-pub',
      httpStatus: 200,
      httpOk: true,
      data: { ok: true, publicationStatus: 'Published', publicationGeneration: 2, mediaDeliveryPending: false },
    },
    finalProject: {
      publication_status: 'Published',
      publication_generation: 2,
      active_publication_op_id: null,
      active_publication_state: 'published',
    },
    finalMediaRows: [
      {
        id: 'm-1',
        cloudinary_asset_id: 'asset-immutable-1',
        cloudinary_delivery_type: 'upload',
        cloudinary_public_id: 'ksa/projects/p1/pub/g2-abcd/k1',
      },
    ],
    expectedAssetIdsByMediaId: ASSET_MAP,
    opAuditRows: [
      { id: 'op-draft', target_status: 'Draft', status: 'completed', created_at: '2026-12-20T00:00:01Z', updated_at: '2026-12-20T00:00:02Z' },
      { id: 'op-pub', target_status: 'Published', status: 'completed', created_at: '2026-12-20T00:00:03Z', updated_at: '2026-12-20T00:00:04Z' },
    ],
    activeOpsCount: 0,
    orphanCount: 0,
    deliveryVerification: { matchesFinalState: true, detail: 'pubImgHTTP=200' },
  })
  assert.equal(res.passed, true)
  assert.equal(res.mode, 'serialized_sequential')
})

// 2. Genuine conflicting active operation rejection (409 Conflict)
await runCase('MIX-MOCK-02_GENUINE_CONFLICT_REJECT', async () => {
  const res = evaluateMixedConcurrencyRace({
    draftCall: {
      operationId: 'op-draft',
      httpStatus: 200,
      httpOk: true,
      data: { ok: true, publicationStatus: 'Draft', originVerified: true, mediaDeliveryPending: false },
    },
    publishCall: {
      operationId: 'op-pub',
      httpStatus: 409,
      httpOk: false,
      data: { ok: false, conflict: true, publicationStatus: 'Draft' },
    },
    finalProject: {
      publication_status: 'Draft',
      publication_generation: 1,
      active_publication_op_id: null,
      active_publication_state: 'idle',
    },
    finalMediaRows: [
      {
        id: 'm-1',
        cloudinary_asset_id: 'asset-immutable-1',
        cloudinary_delivery_type: 'authenticated',
        cloudinary_public_id: 'ksa/projects/p1/draft/k1',
      },
    ],
    expectedAssetIdsByMediaId: ASSET_MAP,
    opAuditRows: [],
    activeOpsCount: 0,
    orphanCount: 0,
    deliveryVerification: { matchesFinalState: true, detail: 'anonRows=0, signedDraftImgHTTP=200' },
  })
  assert.equal(res.passed, true)
  assert.equal(res.mode, 'conflict_rejected')
})

// 3. Legitimate no-op / idempotent response before Draft unpublish completes cleanly
await runCase('MIX-MOCK-03_LEGITIMATE_IDEMPOTENT_NOOP', async () => {
  const res = evaluateMixedConcurrencyRace({
    draftCall: {
      operationId: 'op-draft',
      httpStatus: 200,
      httpOk: true,
      data: { ok: true, publicationStatus: 'Draft', originVerified: true, mediaDeliveryPending: false },
    },
    publishCall: {
      operationId: 'op-pub',
      httpStatus: 200,
      httpOk: true,
      data: { ok: true, idempotent: true, publicationStatus: 'Published', publicationGeneration: 1, mediaDeliveryPending: false },
    },
    finalProject: {
      publication_status: 'Draft',
      publication_generation: 1,
      active_publication_op_id: null,
      active_publication_state: 'idle',
    },
    finalMediaRows: [
      {
        id: 'm-1',
        cloudinary_asset_id: 'asset-immutable-1',
        cloudinary_delivery_type: 'authenticated',
        cloudinary_public_id: 'ksa/projects/p1/draft/k1',
      },
    ],
    expectedAssetIdsByMediaId: ASSET_MAP,
    opAuditRows: [
      { id: 'op-pub', target_status: 'Published', status: 'completed', created_at: '2026-12-20T00:00:01Z', updated_at: '2026-12-20T00:00:01.100Z' },
      { id: 'op-draft', target_status: 'Draft', status: 'completed', created_at: '2026-12-20T00:00:01.200Z', updated_at: '2026-12-20T00:00:02.000Z' },
    ],
    activeOpsCount: 0,
    orphanCount: 0,
    deliveryVerification: { matchesFinalState: true, detail: 'anonRows=0, signedDraftImgHTTP=200' },
  })
  assert.equal(res.passed, true)
  assert.equal(res.mode, 'serialized_idempotent_and_transition')
})

// 4. HTTP 200 with unsuccessful application outcome (ok: false) MUST FAIL
await runCase('MIX-MOCK-04_HTTP200_UNSUCCESSFUL_APP_OUTCOME', async () => {
  const res = evaluateMixedConcurrencyRace({
    draftCall: {
      operationId: 'op-draft',
      httpStatus: 200,
      httpOk: true,
      data: { ok: true, publicationStatus: 'Draft', originVerified: true, mediaDeliveryPending: false },
    },
    publishCall: {
      operationId: 'op-pub',
      httpStatus: 200,
      httpOk: true,
      data: { ok: false, mediaDeliveryPending: true, publicationStatus: 'Draft' },
    },
    finalProject: {
      publication_status: 'Draft',
      publication_generation: 1,
      active_publication_op_id: null,
    },
    finalMediaRows: [
      {
        id: 'm-1',
        cloudinary_asset_id: 'asset-immutable-1',
        cloudinary_delivery_type: 'authenticated',
        cloudinary_public_id: 'ksa/projects/p1/draft/k1',
      },
    ],
    expectedAssetIdsByMediaId: ASSET_MAP,
    opAuditRows: [],
    activeOpsCount: 0,
    orphanCount: 0,
    deliveryVerification: { matchesFinalState: true, detail: 'ok' },
  })
  assert.equal(res.passed, false)
  assert.ok(res.reasons.some((r) => /without confirmed publication/i.test(r)))
})

// 5. Invalid overlapping ownership / unresolved active_publication_op_id MUST FAIL
await runCase('MIX-MOCK-05_INVALID_OVERLAP_OWNERSHIP', async () => {
  const res = evaluateMixedConcurrencyRace({
    draftCall: {
      operationId: 'op-draft',
      httpStatus: 200,
      httpOk: true,
      data: { ok: true, publicationStatus: 'Draft', originVerified: true, mediaDeliveryPending: false },
    },
    publishCall: {
      operationId: 'op-pub',
      httpStatus: 200,
      httpOk: true,
      data: { ok: true, publicationStatus: 'Published', publicationGeneration: 2, mediaDeliveryPending: false },
    },
    finalProject: {
      publication_status: 'Published',
      publication_generation: 2,
      active_publication_op_id: 'stale-op-still-attached',
    },
    finalMediaRows: [
      {
        id: 'm-1',
        cloudinary_asset_id: 'asset-immutable-1',
        cloudinary_delivery_type: 'upload',
        cloudinary_public_id: 'ksa/projects/p1/pub/g2/k1',
      },
    ],
    expectedAssetIdsByMediaId: ASSET_MAP,
    opAuditRows: [
      { id: 'op-draft', target_status: 'Draft', status: 'completed', created_at: '2026-12-20T00:00:01Z', updated_at: '2026-12-20T00:00:02Z' },
      { id: 'op-pub', target_status: 'Published', status: 'in_progress', created_at: '2026-12-20T00:00:01Z', updated_at: '2026-12-20T00:00:03Z' },
    ],
    activeOpsCount: 1,
    orphanCount: 0,
    deliveryVerification: { matchesFinalState: true, detail: 'ok' },
  })
  assert.equal(res.passed, false)
  assert.ok(res.reasons.some((r) => /active_publication_op_id/i.test(r)))
  assert.ok(res.reasons.some((r) => /in_progress/i.test(r)))
})

// 6. Incorrect final publication state (contradicts last completed op or media) MUST FAIL
await runCase('MIX-MOCK-06_INCORRECT_FINAL_STATE', async () => {
  const res = evaluateMixedConcurrencyRace({
    draftCall: {
      operationId: 'op-draft',
      httpStatus: 200,
      httpOk: true,
      data: { ok: true, publicationStatus: 'Draft', originVerified: true, mediaDeliveryPending: false },
    },
    publishCall: {
      operationId: 'op-pub',
      httpStatus: 200,
      httpOk: true,
      data: { ok: true, publicationStatus: 'Published', publicationGeneration: 2, mediaDeliveryPending: false },
    },
    finalProject: {
      publication_status: 'Draft',
      publication_generation: 2,
      active_publication_op_id: null,
    },
    finalMediaRows: [
      {
        id: 'm-1',
        cloudinary_asset_id: 'asset-immutable-1',
        cloudinary_delivery_type: 'upload',
        cloudinary_public_id: 'ksa/projects/p1/pub/g2/k1',
      },
    ],
    expectedAssetIdsByMediaId: ASSET_MAP,
    opAuditRows: [
      { id: 'op-draft', target_status: 'Draft', status: 'completed', created_at: '2026-12-20T00:00:01Z', updated_at: '2026-12-20T00:00:02Z' },
      { id: 'op-pub', target_status: 'Published', status: 'completed', created_at: '2026-12-20T00:00:03Z', updated_at: '2026-12-20T00:00:04Z' },
    ],
    activeOpsCount: 0,
    orphanCount: 0,
    deliveryVerification: { matchesFinalState: true, detail: 'ok' },
  })
  assert.equal(res.passed, false)
  assert.ok(res.reasons.some((r) => /contradicts last completed op/i.test(r)))
  assert.ok(res.reasons.some((r) => /asset_id\/deliveryType/i.test(r)))
})

// 7. Stale operation rejection (fenced HTTP 409)
await runCase('MIX-MOCK-07_STALE_OPERATION_REJECTION', async () => {
  const c = normalizeVisibilitySyncResponse({
    httpStatus: 409,
    httpOk: false,
    targetStatus: 'Published',
    data: { ok: false, conflict: true, fenced: true, fencedBeforeExternalMutation: true, error: 'Stale or expired worker fenced.' },
  })
  assert.equal(c.fenced, true)
  assert.equal(c.conflict, true)
  assert.equal(c.isPublished, false)
})

// 8. Successful lock release (completed op releases active_publication_op_id cleanly)
await runCase('MIX-MOCK-08_SUCCESSFUL_LOCK_RELEASE', async () => {
  const res = evaluateMixedConcurrencyRace({
    draftCall: {
      operationId: 'op-draft',
      httpStatus: 409,
      httpOk: false,
      data: { ok: false, conflict: true },
    },
    publishCall: {
      operationId: 'op-pub',
      httpStatus: 200,
      httpOk: true,
      data: { ok: true, publicationStatus: 'Published', publicationGeneration: 1, mediaDeliveryPending: false },
    },
    finalProject: {
      publication_status: 'Published',
      publication_generation: 1,
      active_publication_op_id: null,
      active_publication_state: 'published',
    },
    finalMediaRows: [
      {
        id: 'm-1',
        cloudinary_asset_id: 'asset-immutable-1',
        cloudinary_delivery_type: 'upload',
        cloudinary_public_id: 'ksa/projects/p1/pub/g1/k1',
      },
    ],
    expectedAssetIdsByMediaId: ASSET_MAP,
    opAuditRows: [],
    activeOpsCount: 0,
    orphanCount: 0,
    deliveryVerification: { matchesFinalState: true, detail: 'pubImgHTTP=200' },
  })
  assert.equal(res.passed, true)
  assert.equal(res.finalStatus, 'Published')
})

// 9. Accurate PASS, FAIL, SKIP, and NOT_APPLICABLE accounting
await runCase('MIX-MOCK-09_RECORDER_FOUR_STATE_ACCOUNTING', async () => {
  const rec = makeAcceptanceRecorder()
  rec.record('T1', true, 'passed')
  rec.record('T2', false, 'failed')
  rec.skip('T3', 'skipped')
  rec.notApplicable('T4', 'project never created')
  const s = rec.summary()
  assert.equal(s.total, 4)
  assert.equal(s.passed, 1)
  assert.equal(s.failed, 1)
  assert.equal(s.skipped, 1)
  assert.equal(s.notApplicable, 1)
})

const passedCount = results.filter((r) => r.passed).length
console.log(`\nConcurrency Acceptance Mock Suite: ${passedCount}/${results.length} passed.`)
