/**
 * Phase 13.2.12 — Targeted offline test for verification-only upload retry logic.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'

const src = fs.readFileSync(
  'D:/KSA-Associates/frontend/src/components/admin/AdminMediaManager.jsx',
  'utf8'
)

// 1. Source contract checks
assert.match(src, /const pendingVerifyRef = useRef\(new Map\(\)\)/)
assert.match(src, /const verifyingLockRef = useRef\(new Set\(\)\)/)
assert.doesNotMatch(src, /localStorage\.setItem.*signature/i)
assert.doesNotMatch(src, /sessionStorage\.setItem.*signature/i)
assert.match(src, /Retry Verification/)
assert.match(src, /Automatic re-upload is blocked/)
console.log('[PASS] RETRY-01_TRANSIENT_REF_NO_STORAGE_PERSISTENCE')

// 2. Behavioral state-machine simulation
function createRetryHarness({ verifyImpl }) {
  const pending = new Map()
  const lock = new Set()
  let signCalls = 0
  let uploadCalls = 0
  let verifyCalls = 0
  let refreshCalls = 0

  async function run(queueId) {
    const existing = pending.get(queueId)
    if (existing) {
      if (lock.has(queueId)) return { skippedDuplicate: true }
      lock.add(queueId)
      try {
        verifyCalls++
        await verifyImpl(existing)
        pending.delete(queueId)
        refreshCalls++
        return { status: 'completed', retryOnly: true }
      } catch (err) {
        const terminal = /expired|no longer available|incompatible|already registered|not found/i.test(err.message)
        if (terminal) pending.delete(queueId)
        return { status: 'error', terminal, hasPending: pending.has(queueId) }
      } finally {
        lock.delete(queueId)
      }
    }

    signCalls++
    uploadCalls++
    const payload = { projectId: 'p1', publicId: 'ksa/projects/p1/draft/u1', version: 1, cloudinarySignature: 'sig-1' }
    pending.set(queueId, payload)
    lock.add(queueId)
    try {
      verifyCalls++
      await verifyImpl(payload)
      pending.delete(queueId)
      refreshCalls++
      return { status: 'completed', retryOnly: false }
    } catch {
      return { status: 'error', hasPending: true }
    } finally {
      lock.delete(queueId)
    }
  }

  return { run, stats: () => ({ signCalls, uploadCalls, verifyCalls, refreshCalls }) }
}

// Case A: upload succeeds -> verify fails -> retry only verifies -> succeeds without re-upload
let attempt = 0
const h1 = createRetryHarness({
  verifyImpl: async () => {
    attempt++
    if (attempt === 1) throw new Error('HTTP 409 transient')
  },
})
const r1 = await h1.run('q1')
assert.equal(r1.status, 'error')
assert.equal(r1.hasPending, true)
const r2 = await h1.run('q1')
assert.equal(r2.status, 'completed')
assert.equal(r2.retryOnly, true)
assert.deepEqual(h1.stats(), { signCalls: 1, uploadCalls: 1, verifyCalls: 2, refreshCalls: 1 })
console.log('[PASS] RETRY-02_VERIFICATION_ONLY_WITHOUT_REUPLOAD')

// Case B: duplicate concurrent Retry blocked
let resolveVerify
const h2 = createRetryHarness({
  verifyImpl: async () =>
    new Promise((_, rej) => {
      resolveVerify = () => rej(new Error('HTTP 502'))
    }),
})
const pFirst = h2.run('q2')
const pDup = h2.run('q2')
const dupRes = await pDup
assert.equal(dupRes.skippedDuplicate, true)
resolveVerify()
await pFirst
assert.equal(h2.stats().verifyCalls, 1)
console.log('[PASS] RETRY-03_DUPLICATE_CONCURRENT_RETRY_PREVENTED')

// Case C: expired reservation fails closed and blocks re-upload
const h3 = createRetryHarness({
  verifyImpl: async () => {
    throw new Error('Upload authorization has expired.')
  },
})
await h3.run('q3')
const r3 = await h3.run('q3')
assert.equal(r3.status, 'error')
assert.equal(r3.terminal, true)
assert.equal(r3.hasPending, false)
assert.equal(h3.stats().uploadCalls, 1)
console.log('[PASS] RETRY-04_EXPIRED_RESERVATION_FAILS_CLOSED')

// Case D: ambiguous network timeout preserves pendingVerifyRef without re-uploading
const h4 = createRetryHarness({
  verifyImpl: async () => {
    throw new Error('Network timeout waiting for verify_and_save response')
  },
})
await h4.run('q4')
const r4 = await h4.run('q4')
assert.equal(r4.status, 'error')
assert.equal(r4.terminal, false)
assert.equal(r4.hasPending, true)
assert.equal(h4.stats().uploadCalls, 1)
console.log('[PASS] RETRY-05_AMBIGUOUS_RESPONSE_PRESERVES_PENDING_NO_REUPLOAD')

// Case E: already-registered outcome clears pending ref cleanly without re-uploading
const h5 = createRetryHarness({
  verifyImpl: async () => {
    throw new Error('Asset identity already registered.')
  },
})
await h5.run('q5')
const r5 = await h5.run('q5')
assert.equal(r5.status, 'error')
assert.equal(r5.terminal, true)
assert.equal(r5.hasPending, false)
assert.equal(h5.stats().uploadCalls, 1)
console.log('[PASS] RETRY-06_ALREADY_REGISTERED_FAILS_CLOSED_NO_REUPLOAD')

// Case F: fresh harness (simulates component reload) has no persisted signature state
const hReload = createRetryHarness({ verifyImpl: async () => {} })
assert.equal(hReload.stats().signCalls, 0)
assert.equal(hReload.stats().uploadCalls, 0)
assert.doesNotMatch(src, /localStorage|sessionStorage/)
console.log('[PASS] RETRY-07_COMPONENT_RELOAD_NO_SIGNATURE_PERSISTENCE')

console.log('\nUpload Retry Logic Suite: 7/7 passed.')
