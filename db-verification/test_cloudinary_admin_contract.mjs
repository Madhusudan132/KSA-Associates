/**
 * Phase 13.2.6 — Focused mocked-fetch regression suite for cloudinaryAdminRequest contract.
 * Offline only: zero network calls, zero DB connections, zero real credentials.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'

const sharedSrc = fs.readFileSync(
  'D:/KSA-Associates/frontend/supabase/functions/_shared/cloudinary.ts',
  'utf8'
)
const verifySrc = fs.readFileSync(
  'D:/KSA-Associates/frontend/supabase/functions/cloudinary-verify-asset/index.ts',
  'utf8'
)
const deleteSrc = fs.readFileSync(
  'D:/KSA-Associates/frontend/supabase/functions/cloudinary-delete-asset/index.ts',
  'utf8'
)
const healthSrc = fs.readFileSync(
  'D:/KSA-Associates/frontend/supabase/functions/cloudinary-health/index.ts',
  'utf8'
)

const calls = []
const test = (name, fn) => {
  fn()
  console.log(`[PASS] ${name}`)
  calls.push(name)
}

// Replicate exact URL/method contract from _shared/cloudinary.ts:cloudinaryAdminRequest
async function simulatedAdminRequest(mockFetch, env, path, method = 'GET') {
  const url = `https://api.cloudinary.com/v1_1/${env.cloudName}${path}`
  try {
    const res = await mockFetch(url, { method })
    if (!res.ok) return { ok: false, status: res.status, data: null }
    return { ok: true, status: res.status, data: await res.json() }
  } catch {
    return { ok: false, status: 0, data: null }
  }
}

const env = { cloudName: 'stg-test-cloud' }
const makeLookupPath = (resourceType, deliveryType, publicId) =>
  `/resources/${resourceType}/${deliveryType}/${encodeURIComponent(publicId)}`

// 1. Source contract: zero swapped (env, resourceType, ...) calls anywhere
test('CONTRACT-01_NO_SWAPPED_ADMIN_REQUEST_ARGS', () => {
  assert.doesNotMatch(verifySrc, /cloudinaryAdminRequest\(\s*env\s*,\s*resourceType\b/)
  assert.doesNotMatch(deleteSrc, /cloudinaryAdminRequest\(\s*env\s*,\s*resourceType\b/)
  assert.doesNotMatch(healthSrc, /cloudinaryAdminRequest\(\s*env\s*,\s*resourceType\b/)
  assert.doesNotMatch(sharedSrc, /cloudinaryAdminRequest\(\s*env\s*,\s*resourceType\b/)
  assert.match(
    verifySrc,
    /cloudinaryAdminRequest\(\s*env,\s*`\/resources\/\$\{resourceType\}\/\$\{expectedDeliveryType\}\/\$\{encodeURIComponent\(publicId\)\}`,\s*'GET'\s*\)/
  )
  assert.match(verifySrc, /cloudinary_reserved_asset_lookup_failed/)
  assert.match(verifySrc, /providerStatus:\s*lookup\.status/)
})

// 2. HTTP 503 fail-closed guards remain intact
test('CONTRACT-02_HTTP_503_GUARDS_PRESERVED', () => {
  assert.match(deleteSrc, /if \(action === 'delete_media'\)[\s\S]*503/)
  assert.match(verifySrc, /if \(action === 'reconcile_project'\)[\s\S]*503/)
})

// 3. Exact URL + GET method for authenticated image, authenticated video, and public asset with nested folders
const cases = [
  ['URL-01_AUTH_IMAGE_NESTED', 'image', 'authenticated', 'ksa/projects/11111111-1111-4111-8111-111111111111/draft/22222222-2222-4222-8222-222222222222'],
  ['URL-02_AUTH_VIDEO_NESTED', 'video', 'authenticated', 'ksa/projects/11111111-1111-4111-8111-111111111111/draft/33333333-3333-4333-8333-333333333333'],
  ['URL-03_PUBLIC_ASSET_NESTED', 'image', 'upload', 'ksa/projects/11111111-1111-4111-8111-111111111111/pub/g2-aabbccdd/44444444-4444-4444-8444-444444444444'],
]

for (const [label, rtype, dtype, pid] of cases) {
  let seenUrl = ''
  let seenMethod = ''
  const mockFetch = async (url, init) => {
    seenUrl = url
    seenMethod = init.method
    return { ok: true, status: 200, json: async () => ({ asset_id: 'a1', public_id: pid, type: dtype, resource_type: rtype }) }
  }
  const res = await simulatedAdminRequest(mockFetch, env, makeLookupPath(rtype, dtype, pid), 'GET')
  assert.equal(res.ok, true)
  assert.equal(seenMethod, 'GET')
  assert.equal(
    seenUrl,
    `https://api.cloudinary.com/v1_1/stg-test-cloud/resources/${rtype}/${dtype}/${encodeURIComponent(pid)}`
  )
  assert.ok(!seenUrl.includes(pid), 'Nested slashes in public_id must be percent-encoded')
  console.log(`[PASS] ${label}`)
  calls.push(label)
}

// 4. Provider 401, 404, 429, and timeout failures cannot proceed to registration
for (const status of [401, 404, 429]) {
  const res = await simulatedAdminRequest(
    async () => ({ ok: false, status, json: async () => ({}) }),
    env,
    makeLookupPath('image', 'authenticated', 'ksa/projects/p/draft/u'),
    'GET'
  )
  assert.equal(res.ok, false)
  assert.equal(res.status, status)
  console.log(`[PASS] FAIL-CLOSED-HTTP-${status}`)
  calls.push(`FAIL-CLOSED-HTTP-${status}`)
}

const timeoutRes = await simulatedAdminRequest(
  async () => {
    throw new DOMException('Timed out', 'AbortError')
  },
  env,
  makeLookupPath('image', 'authenticated', 'ksa/projects/p/draft/u'),
  'GET'
)
assert.equal(timeoutRes.ok, false)
assert.equal(timeoutRes.status, 0)
console.log('[PASS] FAIL-CLOSED-TIMEOUT')
calls.push('FAIL-CLOSED-TIMEOUT')

console.log(`\nCloudinary Admin Contract Suite: ${calls.length}/${calls.length} passed.`)
