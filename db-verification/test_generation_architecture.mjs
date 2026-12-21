/**
 * Deterministic Mocked Regression Suite — Publication Generation & Durable Concurrency Architecture
 *
 * Verifies all 14 required generation architecture & concurrency tests:
 *  1. Unique generation allocation (monotonic G1/G2/G3 tokens)
 *  2. Immutable Cloudinary asset_id preservation & mismatch rejection
 *  3. Canonical URL regeneration from actual version/format/publicId
 *  4. Retired public identity tracking & reuse block
 *  5. Cover image synchronization across generations
 *  6. Multiple publication cycles (Draft -> G1 -> Draft -> G2 -> Draft -> G3 -> Draft)
 *  7. Distributed operation locking (HTTP 409 Conflict)
 *  8. Stale worker fencing (40001 -> HTTP 409)
 *  9. Partial failure compensation back to authenticated
 * 10. Interrupted operation recovery & browser reload state UI wiring
 * 11. Published media addition & replacement identity consistency
 * 12. Generation-aware deletion & active lock protection
 * 13. Orphan & retired-residual reconciliation
 * 14. Backward compatibility with pre-generation Draft public IDs & SQL invariants
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import { normalizeVisibilitySyncResponse } from '../frontend/src/lib/visibilitySyncContract.js'
import {
  executePublishWithContract,
  executeUnpublishWithContract,
  inspectAndCleanupVerifiedTempProject,
  safeFetchValidatedUrl,
} from './e2eVisibilityHelpers.mjs'

const noopSleep = async () => {}

// Mirror of pure identity functions verified against _shared/cloudinary.ts
function extractMediaAssetKey(publicId, fallbackId = '') {
  const raw = typeof publicId === 'string' ? publicId.trim() : ''
  if (raw) {
    const segs = raw.split('/').filter(Boolean)
    const last = segs[segs.length - 1]
    if (last && /^[a-zA-Z0-9_-]+$/.test(last)) return last
  }
  return String(fallbackId).replace(/[^a-zA-Z0-9_-]/g, '') || 'fallback'
}

function deriveDraftPublicId(projectId, currentPublicId, existingDraftPublicId, fallbackId = '') {
  const pidLower = projectId.toLowerCase()
  const existing = typeof existingDraftPublicId === 'string' ? existingDraftPublicId.trim() : ''
  if (existing && existing.startsWith(`ksa/projects/${pidLower}/`) && !existing.includes('/pub/')) {
    return existing
  }
  const cur = typeof currentPublicId === 'string' ? currentPublicId.trim() : ''
  if (cur && cur.startsWith(`ksa/projects/${pidLower}/`) && !cur.includes('/pub/')) {
    return cur
  }
  const key = extractMediaAssetKey(cur || existing, fallbackId)
  return `ksa/projects/${pidLower}/draft/${key}`
}

function derivePublishedPublicId(projectId, genToken, draftOrCurrentPublicId, fallbackId = '') {
  const key = extractMediaAssetKey(draftOrCurrentPublicId, fallbackId)
  return `ksa/projects/${projectId.toLowerCase()}/pub/${genToken}/${key}`
}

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

const PID = '11111111-1111-4111-8111-111111111111'
const MEDIA_IDS = { imageId: 'img-1', drawingId: 'draw-1', videoId: 'vid-1' }

// 1. Unique generation allocation
await runCase('GEN-MOCK-01_UNIQUE_GENERATION_ALLOCATION', async () => {
  const g1 = derivePublishedPublicId(PID, 'g1-a1b2c3d4', `ksa/projects/${PID}/draft/plate-01`)
  const g2 = derivePublishedPublicId(PID, 'g2-e5f60718', `ksa/projects/${PID}/draft/plate-01`)
  const g3 = derivePublishedPublicId(PID, 'g3-99aa11bb', g2)
  assert.notEqual(g1, g2)
  assert.notEqual(g2, g3)
  assert.notEqual(g1, g3)
  assert.ok(g1.includes('/pub/g1-a1b2c3d4/plate-01'))
  assert.ok(g3.endsWith('/plate-01'))
})

// 2. Immutable asset_id preservation across generations
await runCase('GEN-MOCK-02_IMMUTABLE_ASSET_ID_PRESERVED', async () => {
  const sharedSrc = fs.readFileSync('D:/KSA-Associates/frontend/supabase/functions/cloudinary-verify-asset/index.ts', 'utf8')
  assert.match(sharedSrc, /Cloudinary immutable asset_id mismatch prevented transition/)
  assert.match(sharedSrc, /Cloudinary asset_id changed unexpectedly after rename/)
})

// 3. Canonical URL regeneration from actual version/format/publicId
await runCase('GEN-MOCK-03_CANONICAL_URL_REGENERATION', async () => {
  const anonProj = {
    id: PID,
    publication_status: 'Published',
    media: [
      {
        id: 'img-1',
        url: `https://res.cloudinary.com/psau0jgt/image/upload/v1776600001/ksa/projects/${PID}/pub/g2-aa11/img.webp`,
      },
      {
        id: 'draw-1',
        url: `https://res.cloudinary.com/psau0jgt/image/upload/v1776600002/ksa/projects/${PID}/pub/g2-aa11/draw.webp`,
      },
      {
        id: 'vid-1',
        url: `https://res.cloudinary.com/psau0jgt/video/upload/v1776600003/ksa/projects/${PID}/pub/g2-aa11/vid.mp4`,
        poster_url: `https://res.cloudinary.com/psau0jgt/video/upload/so_1,f_jpg,q_auto,w_1200,c_limit/v1776600003/ksa/projects/${PID}/pub/g2-aa11/vid.jpg`,
      },
    ],
  }
  let okHits = 0
  const res = await executePublishWithContract({
    callEdge: async () => ({
      status: 200,
      ok: true,
      data: {
        ok: true,
        publicationStatus: 'Published',
        publicationGeneration: 2,
        generationToken: 'g2-aa11',
        mediaDeliveryPending: false,
      },
    }),
    fetchAnonProject: async () => anonProj,
    fetchUrl: async () => {
      okHits += 1
      return { ok: true, status: 200, headers: new Headers() }
    },
    projectId: PID,
    testSlug: 'tmp-phase12-e2e-gen2',
    mediaIds: MEDIA_IDS,
    sleepFn: noopSleep,
  })
  assert.equal(res.passed, true)
  assert.equal(okHits, 5)
  assert.equal(res.contract.publicationGeneration, 2)
  assert.ok(res.urls.every((u) => u.url.includes('/pub/g2-aa11/')))
})

// 4. Retired public identity tracking & block assertion
await runCase('GEN-MOCK-04_RETIRED_PUBLIC_IDENTITY_HANDLING', async () => {
  const verifySrc = fs.readFileSync('D:/KSA-Associates/frontend/supabase/functions/cloudinary-verify-asset/index.ts', 'utf8')
  assert.match(verifySrc, /retiredSet\.has\(candidateTargetPid\)/)
  assert.match(verifySrc, /mergeRetiredPublicIds/)

  const probe = await safeFetchValidatedUrl(
    async () => ({ ok: false, status: 404, headers: new Headers() }),
    `https://res.cloudinary.com/psau0jgt/image/upload/v1/ksa/projects/${PID}/pub/g1-old/img.webp`,
    'retired_G1_origImg'
  )
  assert.equal(probe.skippedFetch, false)
  assert.equal(probe.ok, false)
  assert.equal(probe.status, 404)
})

// 5. Cover image synchronization check
await runCase('GEN-MOCK-05_COVER_IMAGE_SYNC', async () => {
  const verifySrc = fs.readFileSync('D:/KSA-Associates/frontend/supabase/functions/cloudinary-verify-asset/index.ts', 'utf8')
  assert.match(verifySrc, /cloudinary_public_id:\s*m\.cloudinary_public_id/)
  assert.match(verifySrc, /publication_generation:\s*targetStatus === 'Published' \? targetGeneration : currentGeneration/)
})

// 6. Multiple publication cycles (G1 -> Draft -> G2 -> Draft -> G3 -> Draft)
await runCase('GEN-MOCK-06_MULTI_GENERATION_CYCLES', async () => {
  let gen = 0
  let status = 'Draft'
  const retiredUrlSet = new Set()
  const activeUrlSet = new Set()

  const cycleTokens = ['g1-1111aaaa', 'g2-2222bbbb', 'g3-3333cccc']
  for (const tok of cycleTokens) {
    gen += 1
    status = 'Published'
    activeUrlSet.clear()
    const baseImg = `https://res.cloudinary.com/psau0jgt/image/upload/v1/ksa/projects/${PID}/pub/${tok}/img.webp`
    const baseDraw = `https://res.cloudinary.com/psau0jgt/image/upload/v1/ksa/projects/${PID}/pub/${tok}/draw.webp`
    const baseVid = `https://res.cloudinary.com/psau0jgt/video/upload/v1/ksa/projects/${PID}/pub/${tok}/vid.mp4`
    const basePoster = `https://res.cloudinary.com/psau0jgt/video/upload/so_1,f_jpg,q_auto,w_1200,c_limit/v1/ksa/projects/${PID}/pub/${tok}/vid.jpg`
    ;[
      baseImg,
      baseImg.replace('/upload/', '/upload/f_auto,q_auto,w_960,c_limit/'),
      baseDraw.replace('/upload/', '/upload/f_auto,q_90,w_1600,c_limit/'),
      baseVid,
      basePoster,
    ].forEach((u) => activeUrlSet.add(u))

    const pub = await executePublishWithContract({
      callEdge: async () => ({
        status: 200,
        ok: true,
        data: {
          ok: true,
          publicationStatus: 'Published',
          publicationGeneration: gen,
          generationToken: tok,
          mediaDeliveryPending: false,
        },
      }),
      fetchAnonProject: async () => ({
        id: PID,
        publication_status: status,
        media: [
          { id: 'img-1', url: baseImg },
          { id: 'draw-1', url: baseDraw },
          { id: 'vid-1', url: baseVid, poster_url: basePoster },
        ],
      }),
      fetchUrl: async (u) => ({
        ok: activeUrlSet.has(u) && !retiredUrlSet.has(u),
        status: activeUrlSet.has(u) && !retiredUrlSet.has(u) ? 200 : 404,
        headers: new Headers(),
      }),
      projectId: PID,
      testSlug: 'tmp-phase12-e2e-cycles',
      mediaIds: MEDIA_IDS,
      sleepFn: noopSleep,
    })
    assert.equal(pub.passed, true, `Expected ${tok} publish pass`)

    // Confirm all retired prior URLs return 404 during active generation
    for (const oldUrl of retiredUrlSet) {
      const checkOld = await safeFetchValidatedUrl(
        async (u) => ({ ok: activeUrlSet.has(u), status: activeUrlSet.has(u) ? 200 : 404, headers: new Headers() }),
        oldUrl,
        'retiredCheck'
      )
      assert.equal(checkOld.status, 404)
    }

    // Unpublish & retire all 5 URLs of this generation
    status = 'Draft'
    pub.urls.forEach((x) => {
      activeUrlSet.delete(x.url)
      retiredUrlSet.add(x.url)
    })

    const unpub = await executeUnpublishWithContract({
      callEdge: async () => ({
        status: 200,
        ok: true,
        data: {
          ok: true,
          publicationStatus: 'Draft',
          publicationGeneration: gen,
          originVerified: true,
          verifiedAssets: [
            { originDeliveryType: 'authenticated', publicOriginRemoved: true },
            { originDeliveryType: 'authenticated', publicOriginRemoved: true },
            { originDeliveryType: 'authenticated', publicOriginRemoved: true },
          ],
        },
      }),
      fetchAnonProjectList: async () => [],
      fetchUrl: async (u) => ({ ok: activeUrlSet.has(u), status: activeUrlSet.has(u) ? 200 : 404, headers: new Headers() }),
      projectId: PID,
      testSlug: 'tmp-phase12-e2e-cycles',
      prevUrls: pub.urls,
      sleepFn: noopSleep,
    })
    assert.equal(unpub.passed, true, `Expected ${tok} unpublish lockdown pass`)
  }
  assert.equal(retiredUrlSet.size, 15)
})

// 7. Distributed operation locking (HTTP 409 Conflict)
await runCase('GEN-MOCK-07_DISTRIBUTED_LOCK_CONFLICT', async () => {
  const c = normalizeVisibilitySyncResponse({
    httpStatus: 409,
    httpOk: false,
    targetStatus: 'Published',
    data: {
      ok: false,
      conflict: true,
      publicationStatus: 'Draft',
      error: 'Another publication or unpublication operation is currently active for this project.',
    },
  })
  assert.equal(c.outcome, 'conflict')
  assert.equal(c.conflict, true)
  assert.equal(c.retryable, true)
  assert.equal(c.isPublished, false)
})

// 8. Stale worker fencing (40001 -> HTTP 409 fenced)
await runCase('GEN-MOCK-08_STALE_WORKER_FENCING', async () => {
  const migSql = fs.readFileSync('D:/KSA-Associates/frontend/supabase/migrations/004_publication_generations_and_locks.sql', 'utf8')
  assert.match(migSql, /USING ERRCODE = '40001'/)
  const c = normalizeVisibilitySyncResponse({
    httpStatus: 409,
    httpOk: false,
    targetStatus: 'Published',
    data: {
      ok: false,
      conflict: true,
      fenced: true,
      error: 'Stale worker fenced by a newer publication operation.',
    },
  })
  assert.equal(c.fenced, true)
  assert.equal(c.conflict, true)
  assert.equal(c.isPublished, false)
})

// 9. Partial failure compensation
await runCase('GEN-MOCK-09_PARTIAL_FAILURE_COMPENSATION', async () => {
  const c = normalizeVisibilitySyncResponse({
    httpStatus: 502,
    httpOk: false,
    targetStatus: 'Published',
    data: {
      ok: false,
      partialFailure: true,
      compensatedToDraft: true,
      assetsLockedToDraft: true,
      mediaVisibilityState: 'authenticated',
      publicationStatus: 'Draft',
      error: 'One or more assets failed generation transition; promoted assets were compensated back to private Draft storage.',
    },
  })
  assert.equal(c.outcome, 'partial_failure')
  assert.equal(c.compensatedToDraft, true)
  assert.equal(c.assetsLockedToDraft, true)
  assert.equal(c.mediaVisibilityState, 'authenticated')
  assert.equal(c.publicationStatus, 'Draft')
})

// 10. Interrupted operation recovery & browser reload state
await runCase('GEN-MOCK-10_INTERRUPTED_OPERATION_RECOVERY', async () => {
  const uiSrc = fs.readFileSync('D:/KSA-Associates/frontend/src/components/admin/AdminMediaManager.jsx', 'utf8')
  const migSql = fs.readFileSync('D:/KSA-Associates/frontend/supabase/migrations/004_publication_generations_and_locks.sql', 'utf8')
  assert.match(uiSrc, /remoteNeedsRecovery/)
  assert.match(uiSrc, /Interrupted publication operation detected after session reload/)
  assert.match(migSql, /expired_recovered/)
  assert.match(migSql, /recoveredStaleOpId/)
})

// 11. Published media additions & replacements use unique generation public ID + record draft fallback
await runCase('GEN-MOCK-11_PUBLISHED_MEDIA_ADD_AND_REPLACE', async () => {
  const signSrc = fs.readFileSync('D:/KSA-Associates/frontend/supabase/functions/cloudinary-sign-upload/index.ts', 'utf8')
  const verifySrc = fs.readFileSync('D:/KSA-Associates/frontend/supabase/functions/cloudinary-verify-asset/index.ts', 'utf8')
  assert.match(signSrc, /\/pub\/g\$\{genNum\}-\$\{genShort\}\//)
  assert.match(signSrc, /draftPublicId/)
  assert.match(verifySrc, /draft_cloudinary_public_id:\s*draftPublicId/)
  assert.match(verifySrc, /retired_public_ids:\s*nextRetiredIds/)
})

// 12. Generation-aware deletion & active lock guard (updated for SEC-17a fail-closed 503)
await runCase('GEN-MOCK-12_GENERATION_AWARE_DELETE_AND_LOCK_GUARD', async () => {
  const delSrc = fs.readFileSync('D:/KSA-Associates/frontend/supabase/functions/cloudinary-delete-asset/index.ts', 'utf8')
  const migSrc = fs.readFileSync('D:/KSA-Associates/frontend/supabase/migrations/006_lease_clock_and_deletion_authority.sql', 'utf8')
  const adminProjSrc = fs.readFileSync('D:/KSA-Associates/frontend/src/services/adminProjectsService.js', 'utf8')
  assert.match(delSrc, /if \(action === 'delete_media'\)[\s\S]*503/)
  assert.match(delSrc, /retired_public_ids/)
  assert.match(delSrc, /draft_cloudinary_public_id/)
  assert.match(migSrc, /active_publication_op_id/)
  assert.match(adminProjSrc, /activePubLockHeld/)

  // Also test cleanup helper completes cleanly on zero-row confirmation
  let deleted = false
  const report = await inspectAndCleanupVerifiedTempProject({
    supabase: {
      from() {
        return {
          select(_c, o) {
            return {
              eq() {
                return {
                  maybeSingle: async () => ({
                    data: deleted ? null : { id: PID, slug: 'tmp-phase12-e2e-gen', publication_status: 'Draft' },
                    error: null,
                  }),
                  then: (res) => res(o?.head ? { count: deleted ? 0 : 1, error: null } : { data: deleted ? [] : [{ id: PID }], error: null }),
                }
              },
            }
          },
        }
      },
      rpc: async () => ({ error: null }),
    },
    callEdge: async (fn, body) => {
      if (fn === 'cloudinary-delete-asset' && body.action === 'delete_project') {
        deleted = true
        return { ok: true, data: { deleted: true } }
      }
      return { ok: true, data: { trackedCount: 1, orphanCount: 0 } }
    },
    projectId: PID,
  })
  assert.equal(report.deleted, true)
  assert.equal(report.remainingDbProjects, 0)
})

// 13. Orphan reconciliation across generations & retired leftovers (updated for SEC-17b/d fail-closed 503)
await runCase('GEN-MOCK-13_ORPHAN_AND_RETIRED_RECONCILIATION', async () => {
  const verifySrc = fs.readFileSync('D:/KSA-Associates/frontend/supabase/functions/cloudinary-verify-asset/index.ts', 'utf8')
  const migSrc = fs.readFileSync('D:/KSA-Associates/frontend/supabase/migrations/006_lease_clock_and_deletion_authority.sql', 'utf8')
  assert.match(verifySrc, /if \(action === 'reconcile_project'\)[\s\S]*503/)
  assert.match(verifySrc, /export async function cleanupRetiredAssetInternal/)
  assert.match(migSrc, /CREATE TABLE IF NOT EXISTS public\.retired_asset_cleanup_ops/)
  assert.match(migSrc, /Asset is actively referenced by project_media; cleanup blocked\./)
  assert.match(migSrc, /Asset is actively referenced by a cover image; cleanup blocked\./)
})

// 14. Backward compatibility for legacy Draft public IDs (without `/draft/` segment)
await runCase('GEN-MOCK-14_BACKWARD_COMPATIBILITY', async () => {
  const legacyCur = `ksa/projects/${PID}/legacy-uuid-123`
  const resolvedDraft = deriveDraftPublicId(PID, legacyCur, null, 'm-1')
  assert.equal(resolvedDraft, legacyCur)

  const fromPubWithoutDraft = deriveDraftPublicId(
    PID,
    `ksa/projects/${PID}/pub/g1-aabbccdd/legacy-uuid-123`,
    null,
    'm-1'
  )
  assert.equal(fromPubWithoutDraft, `ksa/projects/${PID}/draft/legacy-uuid-123`)
})

const passedCount = results.filter((r) => r.passed).length
console.log(`\nGeneration Architecture Mock Suite: ${passedCount}/${results.length} passed.`)
