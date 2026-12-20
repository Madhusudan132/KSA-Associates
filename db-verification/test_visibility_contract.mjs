/**
 * Deterministic Mocked Regression Tests for Publication Visibility Response Contract
 *
 * Tests shared contract module (`frontend/src/lib/visibilitySyncContract.js`)
 * and E2E helpers (`db-verification/e2eVisibilityHelpers.mjs`) across all 12 required scenarios,
 * and verifies that `adminMediaService.js` and `AdminMediaManager.jsx` share the same contract.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  extractAndValidatePublicProjectMedia,
  normalizeVisibilitySyncResponse,
  validateHttpUrl,
} from '../frontend/src/lib/visibilitySyncContract.js'
import {
  callEdgeWithTimeout,
  executePublishWithContract,
  executeUnpublishWithContract,
  inspectAndCleanupVerifiedTempProject,
  safeFetchValidatedUrl,
} from './e2eVisibilityHelpers.mjs'

const noopSleep = async () => {}
const MEDIA_IDS = { imageId: 'img-1', drawingId: 'draw-1', videoId: 'vid-1' }

function makeValidPublishedAnonProject() {
  return {
    id: 'proj-1',
    publication_status: 'Published',
    media: [
      {
        id: 'img-1',
        url: 'https://res.cloudinary.com/psau0jgt/image/upload/v1776600001/ksa/projects/proj-1/plate.webp',
      },
      {
        id: 'draw-1',
        url: 'https://res.cloudinary.com/psau0jgt/image/upload/v1776600002/ksa/projects/proj-1/plan.webp',
      },
      {
        id: 'vid-1',
        url: 'https://res.cloudinary.com/psau0jgt/video/upload/v1776600003/ksa/projects/proj-1/walkthrough.mp4',
        poster_url:
          'https://res.cloudinary.com/psau0jgt/video/upload/so_1,f_jpg,q_auto,w_1200,c_limit/v1776600003/ksa/projects/proj-1/walkthrough.jpg',
      },
    ],
  }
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

// 1. Successful publication response
await runCase('MOCK-01_SUCCESSFUL_PUBLICATION', async () => {
  let fetchedUrls = []
  const res = await executePublishWithContract({
    callEdge: async () => ({
      status: 200,
      ok: true,
      timedOut: false,
      data: {
        ok: true,
        publicationStatus: 'Published',
        mediaDeliveryPending: false,
        partialFailure: false,
        transitionedCount: 3,
      },
    }),
    fetchAnonProject: async () => makeValidPublishedAnonProject(),
    fetchUrl: async (url) => {
      fetchedUrls.push(url)
      return { ok: true, status: 200, headers: new Headers() }
    },
    projectId: 'proj-1',
    testSlug: 'tmp-phase12-e2e-mock',
    mediaIds: MEDIA_IDS,
    sleepFn: noopSleep,
  })

  assert.equal(res.passed, true)
  assert.equal(res.contract.outcome, 'published')
  assert.equal(res.contract.isPublished, true)
  assert.equal(res.urls.length, 5)
  assert.equal(fetchedUrls.length, 5)
})

// 2. HTTP 200 with mediaDeliveryPending=true (never treats HTTP 200 as published; skips anon query & empty fetch)
await runCase('MOCK-02_HTTP200_MEDIA_DELIVERY_PENDING', async () => {
  let anonQueries = 0
  let fetched = 0
  const res = await executePublishWithContract({
    callEdge: async () => ({
      status: 200,
      ok: true,
      timedOut: false,
      data: {
        ok: false,
        mediaDeliveryPending: true,
        compensatedToDraft: true,
        assetsLockedToDraft: true,
        mediaVisibilityState: 'authenticated',
        publicationStatus: 'Draft',
        pendingUrls: ['https://res.cloudinary.com/psau0jgt/image/upload/v1/test.webp'],
        pendingDetails: [{ label: 'Image original', status: 404, xCache: 'Hit from cloudfront', age: '5' }],
      },
    }),
    fetchAnonProject: async () => {
      anonQueries += 1
      return null
    },
    fetchUrl: async () => {
      fetched += 1
      return { ok: false, status: 0, headers: new Headers() }
    },
    projectId: 'proj-1',
    testSlug: 'tmp-phase12-e2e-mock',
    mediaIds: MEDIA_IDS,
    maxSyncWaitMs: 0,
    sleepFn: noopSleep,
  })

  assert.equal(res.passed, false)
  assert.equal(res.contract.outcome, 'pending')
  assert.equal(res.contract.isPublished, false)
  assert.equal(res.contract.publicationStatus, 'Draft')
  assert.equal(res.contract.compensatedToDraft, true)
  assert.equal(res.contract.assetsLockedToDraft, true)
  assert.equal(anonQueries, 0, 'Must not query anon project when Edge sync stayed Draft')
  assert.equal(fetched, 0, 'Must not call fetch with missing URLs')
})

// 3. HTTP 200 with ok=false (without mediaDeliveryPending)
await runCase('MOCK-03_HTTP200_OK_FALSE', async () => {
  const c = normalizeVisibilitySyncResponse({
    httpStatus: 200,
    httpOk: true,
    targetStatus: 'Published',
    data: { ok: false, publicationStatus: 'Draft' },
  })
  assert.equal(c.isPublished, false)
  assert.equal(c.outcome, 'invalid_response')
  assert.equal(c.appOk, false)
  assert.match(c.error, /ok=false/i)
})

// 4. HTTP 502 partial failure (does not falsely claim privacy if assetsLockedToDraft=false)
await runCase('MOCK-04_HTTP502_PARTIAL_FAILURE', async () => {
  const c = normalizeVisibilitySyncResponse({
    httpStatus: 502,
    httpOk: false,
    targetStatus: 'Published',
    data: {
      ok: false,
      partialFailure: true,
      compensatedToDraft: true,
      assetsLockedToDraft: false,
      mediaVisibilityState: 'mixed_or_exposed',
      publicationStatus: 'Draft',
      error: 'One or more assets failed visibility transition and some assets could not be locked back to Draft.',
    },
  })
  assert.equal(c.isPublished, false)
  assert.equal(c.outcome, 'partial_failure')
  assert.equal(c.partialFailure, true)
  assert.equal(c.assetsLockedToDraft, false)
  assert.equal(c.mediaVisibilityState, 'mixed_or_exposed')
  assert.match(c.error, /could not be locked back to Draft/i)
})

// 5. Missing publicationStatus
await runCase('MOCK-05_MISSING_PUBLICATION_STATUS', async () => {
  const c = normalizeVisibilitySyncResponse({
    httpStatus: 200,
    httpOk: true,
    targetStatus: 'Published',
    data: { ok: true, mediaDeliveryPending: false },
  })
  assert.equal(c.isPublished, false)
  assert.equal(c.publicationStatus, null)
  assert.equal(c.outcome, 'invalid_response')
  assert.match(c.error, /publicationStatus/i)
})

// 6. Empty anonymous project query (null returned by maybeSingle)
await runCase('MOCK-06_EMPTY_ANON_PROJECT_QUERY', async () => {
  let fetched = 0
  const res = await executePublishWithContract({
    callEdge: async () => ({
      status: 200,
      ok: true,
      timedOut: false,
      data: { ok: true, publicationStatus: 'Published', mediaDeliveryPending: false },
    }),
    fetchAnonProject: async () => null,
    fetchUrl: async () => {
      fetched += 1
      return { ok: true, status: 200, headers: new Headers() }
    },
    projectId: 'proj-1',
    testSlug: 'tmp-phase12-e2e-mock',
    mediaIds: MEDIA_IDS,
    sleepFn: noopSleep,
  })
  assert.equal(res.passed, false)
  assert.equal(res.mediaCheck.missingProject, true)
  assert.equal(fetched, 0)
  assert.match(res.detail, /anonProjectVisible=false/)
})

// 7. Missing media URL (empty poster_url)
await runCase('MOCK-07_MISSING_MEDIA_URL', async () => {
  const proj = makeValidPublishedAnonProject()
  proj.media[2].poster_url = ''
  const check = extractAndValidatePublicProjectMedia(proj, MEDIA_IDS)
  assert.equal(check.valid, false)
  assert.deepEqual(check.missingFields, ['poster'])

  let fetchCalled = false
  const probe = await safeFetchValidatedUrl(async () => {
    fetchCalled = true
    return { ok: true, status: 200 }
  }, '', 'poster')
  assert.equal(fetchCalled, false)
  assert.equal(probe.skippedFetch, true)
  assert.equal(probe.status, null)
  assert.equal(probe.reason, 'missing')
})

// 8. Invalid media URL (malformed & non-http)
await runCase('MOCK-08_INVALID_MEDIA_URL', async () => {
  const bad1 = validateHttpUrl('not-a-valid-url', 'origImg')
  assert.equal(bad1.valid, false)
  assert.equal(bad1.reason, 'invalid_url')

  const bad2 = validateHttpUrl('javascript:alert(1)', 'origImg')
  assert.equal(bad2.valid, false)
  assert.equal(bad2.reason, 'invalid_protocol')

  let fetchCalled = false
  const probe = await safeFetchValidatedUrl(async () => {
    fetchCalled = true
    return { ok: true, status: 200 }
  }, '::bad-url::', 'origImg')
  assert.equal(fetchCalled, false)
  assert.equal(probe.skippedFetch, true)
  assert.equal(probe.status, null)
})

// 9. Edge Function timeout
await runCase('MOCK-09_EDGE_FUNCTION_TIMEOUT', async () => {
  const raw = await callEdgeWithTimeout(
    async (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const e = new Error('The operation was aborted')
          e.name = 'AbortError'
          reject(e)
        })
      }),
    'https://example.supabase.co',
    'anon',
    'tok',
    'cloudinary-verify-asset',
    { action: 'sync_visibility' },
    { timeoutMs: 15 }
  )
  assert.equal(raw.timedOut, true)
  assert.equal(raw.status, 504)
  const c = normalizeVisibilitySyncResponse({
    httpStatus: raw.status,
    httpOk: raw.ok,
    data: raw.data,
    targetStatus: 'Published',
    timedOut: raw.timedOut,
    transportError: raw.transportError,
  })
  assert.equal(c.outcome, 'timeout')
  assert.equal(c.retryable, true)
  assert.equal(c.isPublished, false)
})

// 10. Successful republishing after initial pending + Cycle 2 unpublish lockdown validation
await runCase('MOCK-10_SUCCESSFUL_REPUBLISHING', async () => {
  let attempt = 0
  const res = await executePublishWithContract({
    callEdge: async () => {
      attempt += 1
      if (attempt === 1) {
        return {
          status: 200,
          ok: true,
          timedOut: false,
          data: {
            ok: false,
            mediaDeliveryPending: true,
            compensatedToDraft: true,
            assetsLockedToDraft: true,
            publicationStatus: 'Draft',
            pendingUrls: ['https://res.cloudinary.com/psau0jgt/image/upload/v1/x.webp'],
          },
        }
      }
      return {
        status: 200,
        ok: true,
        timedOut: false,
        data: {
          ok: true,
          mediaDeliveryPending: false,
          partialFailure: false,
          publicationStatus: 'Published',
          transitionedCount: 3,
        },
      }
    },
    fetchAnonProject: async () => makeValidPublishedAnonProject(),
    fetchUrl: async () => ({ ok: true, status: 200, headers: new Headers() }),
    projectId: 'proj-1',
    testSlug: 'tmp-phase12-e2e-mock',
    mediaIds: MEDIA_IDS,
    maxSyncWaitMs: 10000,
    sleepFn: noopSleep,
  })
  assert.equal(attempt, 2)
  assert.equal(res.passed, true)
  assert.equal(res.urls.length, 5)

  // Verify unpublish helper validates URLs & confirms lockdown
  const unpub = await executeUnpublishWithContract({
    callEdge: async () => ({
      status: 200,
      ok: true,
      data: {
        ok: true,
        publicationStatus: 'Draft',
        originVerified: true,
        verifiedAssets: [
          { originDeliveryType: 'authenticated', publicOriginRemoved: true },
          { originDeliveryType: 'authenticated', publicOriginRemoved: true },
          { originDeliveryType: 'authenticated', publicOriginRemoved: true },
        ],
      },
    }),
    fetchAnonProjectList: async () => [],
    fetchUrl: async () => ({ ok: false, status: 404, headers: new Headers() }),
    projectId: 'proj-1',
    testSlug: 'tmp-phase12-e2e-mock',
    prevUrls: res.urls,
    sleepFn: noopSleep,
  })
  assert.equal(unpub.passed, true)
})

// 11. Idempotent synchronization
await runCase('MOCK-11_IDEMPOTENT_SYNC', async () => {
  const idemOk = normalizeVisibilitySyncResponse({
    httpStatus: 200,
    httpOk: true,
    targetStatus: 'Published',
    data: {
      ok: true,
      publicationStatus: 'Published',
      mediaDeliveryPending: false,
      partialFailure: false,
      transitionedCount: 3,
    },
  })
  assert.equal(idemOk.isPublished, true)
  assert.equal(idemOk.outcome, 'published')

  const idemUnpubOk = normalizeVisibilitySyncResponse({
    httpStatus: 200,
    httpOk: true,
    targetStatus: 'Draft',
    data: {
      ok: true,
      publicationStatus: 'Draft',
      originVerified: true,
      invalidationStatus: 'purged',
    },
  })
  assert.equal(idemUnpubOk.isUnpublished, true)
  assert.equal(idemUnpubOk.assetsLockedToDraft, true)
})

// 12. Fatal error cleanup + genuine studio record guard
await runCase('MOCK-12_FATAL_ERROR_CLEANUP_AND_SAFETY_GUARD', async () => {
  const calls = []
  let deleted = false

  const makeMockSupabase = (slugValue) => ({
    from(table) {
      return {
        select(_cols, opts) {
          return {
            eq() {
              return {
                async maybeSingle() {
                  if (deleted && table === 'projects') return { data: null, error: null }
                  return {
                    data: table === 'projects' ? { id: 'p-test', slug: slugValue, publication_status: 'Published' } : null,
                    error: null,
                  }
                },
                then(resolve) {
                  if (opts?.head) {
                    resolve({ count: deleted ? 0 : 3, error: null })
                  } else {
                    resolve({ data: deleted ? [] : [{ id: 'p-test' }], error: null })
                  }
                },
              }
            },
          }
        },
      }
    },
    async rpc() {
      return { error: null }
    },
  })

  // Must refuse to delete genuine studio slugs
  const genuineReport = await inspectAndCleanupVerifiedTempProject({
    supabase: makeMockSupabase('emerald-villa-residence'),
    callEdge: async (fn, body) => {
      calls.push({ fn, body })
      return { ok: true, data: {} }
    },
    projectId: 'p-genuine',
  })
  assert.equal(genuineReport.skippedNonTest, true)
  assert.equal(genuineReport.deleted, false)
  assert.equal(calls.length, 0)

  // Must revert Published -> Draft, reconcile orphans, delete project, and report 0 remaining
  const testReport = await inspectAndCleanupVerifiedTempProject({
    supabase: makeMockSupabase('tmp-phase12-e2e-999'),
    callEdge: async (fn, body) => {
      calls.push({ fn, body })
      if (fn === 'cloudinary-delete-asset' && body.action === 'delete_project') {
        deleted = true
        return { ok: true, data: { deleted: true } }
      }
      return { ok: true, data: { trackedCount: 3, orphanCount: 0 } }
    },
    projectId: 'p-test',
  })
  assert.equal(testReport.deleted, true)
  assert.equal(testReport.remainingDbProjects, 0)
  assert.equal(testReport.remainingDbMedia, 0)
  assert.equal(testReport.remainingCloudinaryOrphans, 0)
  assert.ok(calls.some((c) => c.fn === 'cloudinary-verify-asset' && c.body.action === 'sync_visibility' && c.body.targetStatus === 'Draft'))
  assert.ok(calls.some((c) => c.fn === 'cloudinary-delete-asset' && c.body.action === 'delete_project'))
})

// Bonus verification: confirm frontend & E2E consume the shared contract module
await runCase('CONTRACT-LINK_SHARED_CONSUMPTION', async () => {
  const serviceSrc = fs.readFileSync('D:/KSA-Associates/frontend/src/services/adminMediaService.js', 'utf8')
  const uiSrc = fs.readFileSync('D:/KSA-Associates/frontend/src/components/admin/AdminMediaManager.jsx', 'utf8')
  const e2eSrc = fs.readFileSync('D:/KSA-Associates/db-verification/verify_phase12_5_e2e.mjs', 'utf8')

  assert.match(serviceSrc, /normalizeVisibilitySyncResponse/)
  assert.match(uiSrc, /res\.outcome\s*===\s*'published'\s*&&\s*res\.isPublished/)
  assert.match(uiSrc, /res\.assetsLockedToDraft/)
  assert.match(e2eSrc, /executePublishWithContract/)
  assert.match(e2eSrc, /safeFetchValidatedUrl/)
})

const passedCount = results.filter((r) => r.passed).length
console.log(`\nContract Mock Suite: ${passedCount}/${results.length} passed.`)
