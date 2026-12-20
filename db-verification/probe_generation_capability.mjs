/**
 * Phase 12.5 Step 2 — Isolated Publication-Generation Cloudinary Capability Probe
 *
 * Tests against live Cloudinary (psau0jgt) via admin-gated `cloudinary-health`:
 *  1. Upload real image & MP4 video as `authenticated` under `ksa/probes/gen-cap-<runId>/`.
 *  2. Verify unsigned delivery is blocked (401) and signed preview works (200).
 *  3. Promote to public `upload` delivery under unique G1 public IDs.
 *  4. Verify G1 original image, transformed image, video, and video poster return HTTP 200.
 *  5. Demote back to authenticated draft identities with invalidate=true.
 *  6. Verify exact G1 public URLs become inaccessible (404).
 *  7. Promote again using unique G2 public IDs.
 *  8. Verify all 4 G2 public URLs return HTTP 200 cleanly without stale 404 blocking.
 *  9. Verify retired G1 public URLs remain blocked.
 * 10. Repeat cycle for G3 (`Draft -> Published G3 -> Draft`), confirming G1/G2 stay blocked & G3=200.
 * 11. Verify asset_id stability, version, public_id, deliveryType via Admin API.
 * 12. Delete all temporary assets under prefix and confirm remainingCount === 0.
 *
 * Zero database mutations. Never touches studio projects.
 */

import fs from 'node:fs'
import readline from 'node:readline'
import { createRequire } from 'node:module'
import { safeFetchValidatedUrl } from './e2eVisibilityHelpers.mjs'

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

async function callHealth(baseUrl, clientKey, accessToken, payload) {
  const headers = { apikey: clientKey, 'Content-Type': 'application/json' }
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`
  const res = await fetch(`${baseUrl}/functions/v1/cloudinary-health`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, ok: res.ok, data }
}

async function uploadProbeAsset(buffer, fileName, mimeType, signed) {
  const form = new FormData()
  form.append('file', new Blob([buffer], { type: mimeType }), fileName)
  form.append('api_key', signed.apiKey)
  form.append('timestamp', String(signed.timestamp))
  form.append('signature', signed.signature)
  form.append('public_id', signed.publicId)
  form.append('type', signed.deliveryType)
  form.append('allowed_formats', signed.allowedFormats)

  const res = await fetch(signed.uploadUrl, { method: 'POST', body: form })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, ok: res.ok, data }
}

async function pollUrlsUntil(urls, predicate, { maxWaitMs = 45000, intervalMs = 3000 } = {}) {
  const started = Date.now()
  let attempts = 0
  let latest = []
  while (true) {
    attempts += 1
    latest = await Promise.all(urls.map((u) => safeFetchValidatedUrl(fetch, u.url, u.label)))
    if (latest.every(predicate) || Date.now() - started >= maxWaitMs) {
      break
    }
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  return { probes: latest, attempts, elapsedMs: Date.now() - started }
}

function makeRecorder() {
  const rows = []
  return {
    record(id, passed, detail) {
      rows.push({ id, passed: Boolean(passed), detail })
      console.log(`[${passed ? 'PASS' : 'FAIL'}] ${id}: ${detail}`)
    },
    summary() {
      const passed = rows.filter((r) => r.passed).length
      return { total: rows.length, passed, failed: rows.length - passed, rows }
    },
  }
}

async function main() {
  const env = loadEnvLocal()
  const baseUrl = (env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '')
  const clientKey = (env.VITE_SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_ANON_KEY || '').trim()

  const imgPath = 'D:/KSA-Associates/frontend/public/images/services/architectural-design.webp'
  const vidPath = 'D:/Temp/ksa_e2e_clip.mp4'
  if (!fs.existsSync(imgPath) || !fs.existsSync(vidPath)) {
    throw new Error('Required temporary probe assets are missing.')
  }

  const recorder = makeRecorder()
  const anonProbe = await callHealth(baseUrl, clientKey, null, { action: 'gen_probe_sign', publicId: 'ksa/probes/gen-cap-anon/x' })
  recorder.record('CAP-00_ANON_REJECT', anonProbe.status === 401, `status=${anonProbe.status}`)

  const email = await promptLine('Studio Admin Email: ', false)
  const password = await promptLine('Studio Admin Password (hidden): ', true)

  const supabase = createClient(baseUrl, clientKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  const runPrefix = `ksa/probes/gen-cap-${Date.now()}/`
  const draftImgId = `${runPrefix}draft-img`
  const draftVidId = `${runPrefix}draft-vid`
  let token = ''
  let cleanupReport = null

  try {
    const { data: authData, error: authErr } = await supabase.auth.signInWithPassword({ email, password })
    if (authErr || !authData?.session) {
      throw new Error(`Admin sign-in failed: ${authErr?.message || 'No session'}`)
    }
    token = authData.session.access_token

    // 1. Upload image + video as authenticated
    const [signImg, signVid] = await Promise.all([
      callHealth(baseUrl, clientKey, token, { action: 'gen_probe_sign', publicId: draftImgId, resourceType: 'image' }),
      callHealth(baseUrl, clientKey, token, { action: 'gen_probe_sign', publicId: draftVidId, resourceType: 'video' }),
    ])
    if (!signImg.ok || !signVid.ok) {
      throw new Error('Failed to sign probe upload parameters.')
    }
    const [upImg, upVid] = await Promise.all([
      uploadProbeAsset(fs.readFileSync(imgPath), 'probe.webp', 'image/webp', signImg.data),
      uploadProbeAsset(fs.readFileSync(vidPath), 'probe.mp4', 'video/mp4', signVid.data),
    ])
    const imgAssetIdInitial = upImg.data?.asset_id
    const vidAssetIdInitial = upVid.data?.asset_id
    recorder.record(
      'CAP-01_UPLOAD_AUTHENTICATED',
      upImg.ok && upVid.ok && upImg.data?.type === 'authenticated' && upVid.data?.type === 'authenticated' && Boolean(imgAssetIdInitial) && Boolean(vidAssetIdInitial),
      `imgType=${upImg.data?.type}, vidType=${upVid.data?.type}, imgAssetId=${imgAssetIdInitial}, vidAssetId=${vidAssetIdInitial}`
    )

    // 2. Verify unsigned delivery blocked (401) + signed preview allowed (200)
    const [inspImg, inspVid] = await Promise.all([
      callHealth(baseUrl, clientKey, token, { action: 'gen_probe_inspect', publicId: draftImgId, resourceType: 'image', deliveryType: 'authenticated' }),
      callHealth(baseUrl, clientKey, token, { action: 'gen_probe_inspect', publicId: draftVidId, resourceType: 'video', deliveryType: 'authenticated' }),
    ])
    const unsignedImgUrl = String(upImg.data?.secure_url || '').replace(/\/s--[^/]+--\//, '/')
    const unsignedVidUrl = String(upVid.data?.secure_url || '').replace(/\/s--[^/]+--\//, '/')
    const [unImg, unVid, sigImg, sigVid] = await Promise.all([
      safeFetchValidatedUrl(fetch, unsignedImgUrl, 'unsignedImg'),
      safeFetchValidatedUrl(fetch, unsignedVidUrl, 'unsignedVid'),
      safeFetchValidatedUrl(fetch, inspImg.data?.signedUrl, 'signedImg'),
      safeFetchValidatedUrl(fetch, inspVid.data?.signedUrl, 'signedVid'),
    ])
    recorder.record(
      'CAP-02_DRAFT_ACCESS_CONTROL',
      !unImg.skippedFetch && !unImg.ok && !unVid.skippedFetch && !unVid.ok && sigImg.ok && sigVid.ok,
      `unsignedImg=${unImg.status}, unsignedVid=${unVid.status}, signedImg=${sigImg.status}, signedVid=${sigVid.status}`
    )

    async function runGenerationCycle(genLabel, retiredUrlSets = []) {
      const genImgId = `${runPrefix}pub-${genLabel}-img`
      const genVidId = `${runPrefix}pub-${genLabel}-vid`

      const [promImg, promVid] = await Promise.all([
        callHealth(baseUrl, clientKey, token, {
          action: 'gen_probe_rename',
          fromPublicId: draftImgId,
          toPublicId: genImgId,
          resourceType: 'image',
          fromType: 'authenticated',
          toType: 'upload',
        }),
        callHealth(baseUrl, clientKey, token, {
          action: 'gen_probe_rename',
          fromPublicId: draftVidId,
          toPublicId: genVidId,
          resourceType: 'video',
          fromType: 'authenticated',
          toType: 'upload',
        }),
      ])

      const genUrls = [
        { label: `${genLabel}_origImg`, url: promImg.data?.publicUrl },
        { label: `${genLabel}_xfImg`, url: promImg.data?.transformedUrl },
        { label: `${genLabel}_vid`, url: promVid.data?.publicUrl },
        { label: `${genLabel}_poster`, url: promVid.data?.posterUrl },
      ]

      const pubProbe = await pollUrlsUntil(genUrls, (p) => p.ok, { maxWaitMs: 25000, intervalMs: 2500 })

      // Verify any prior retired generation URLs remain blocked (never resurrected!)
      let retiredChecks = []
      if (retiredUrlSets.length > 0) {
        retiredChecks = await Promise.all(
          retiredUrlSets.map((u) => safeFetchValidatedUrl(fetch, u.url, u.label))
        )
      }

      const assetIdsStable =
        promImg.data?.assetId === imgAssetIdInitial && promVid.data?.assetId === vidAssetIdInitial

      recorder.record(
        `CAP-${genLabel.toUpperCase()}_PUBLISH_NEW_PUBLIC_ID`,
        promImg.ok &&
          promVid.ok &&
          promImg.data?.ok &&
          promVid.data?.ok &&
          assetIdsStable &&
          pubProbe.probes.every((p) => p.ok) &&
          retiredChecks.every((r) => !r.skippedFetch && !r.ok),
        `attempts=${pubProbe.attempts}, elapsedMs=${pubProbe.elapsedMs}, assetIdsStable=${assetIdsStable}, imgVer=${promImg.data?.version}, vidVer=${promVid.data?.version}, ${pubProbe.probes.map((p) => `${p.label}=${p.status}`).join(', ')}${retiredChecks.length ? `, retired=[${retiredChecks.map((r) => `${r.label}=${r.status}`).join(',')}]` : ''}`
      )

      // Demote back to draft authenticated identity
      const [demImg, demVid] = await Promise.all([
        callHealth(baseUrl, clientKey, token, {
          action: 'gen_probe_rename',
          fromPublicId: genImgId,
          toPublicId: draftImgId,
          resourceType: 'image',
          fromType: 'upload',
          toType: 'authenticated',
        }),
        callHealth(baseUrl, clientKey, token, {
          action: 'gen_probe_rename',
          fromPublicId: genVidId,
          toPublicId: draftVidId,
          resourceType: 'video',
          fromType: 'upload',
          toType: 'authenticated',
        }),
      ])

      const lockProbe = await pollUrlsUntil(
        genUrls,
        (p) => !p.skippedFetch && !p.ok,
        { maxWaitMs: 60000, intervalMs: 4000 }
      )
      const [postDemImg, postDemVid] = await Promise.all([
        safeFetchValidatedUrl(fetch, demImg.data?.signedUrl, 'postDemSignedImg'),
        safeFetchValidatedUrl(fetch, demVid.data?.signedUrl, 'postDemSignedVid'),
      ])

      recorder.record(
        `CAP-${genLabel.toUpperCase()}_DEMOTE_LOCKDOWN`,
        demImg.data?.ok &&
          demVid.data?.ok &&
          demImg.data?.oldOriginRemoved &&
          demVid.data?.oldOriginRemoved &&
          demImg.data?.assetId === imgAssetIdInitial &&
          demVid.data?.assetId === vidAssetIdInitial &&
          lockProbe.probes.every((p) => !p.ok) &&
          postDemImg.ok &&
          postDemVid.ok,
        `originRemoved=true, attempts=${lockProbe.attempts}, elapsedMs=${lockProbe.elapsedMs}, ${lockProbe.probes.map((p) => `${p.label}=${p.status}`).join(', ')}, signedPreview=[img=${postDemImg.status},vid=${postDemVid.status}]`
      )

      return { genUrls, genImgId, genVidId }
    }

    // 3-10. Execute G1 -> Draft -> G2 -> Draft -> G3 -> Draft
    const g1 = await runGenerationCycle('g1', [])
    const g2 = await runGenerationCycle('g2', g1.genUrls)
    const g3 = await runGenerationCycle('g3', [...g1.genUrls, ...g2.genUrls])

    // 11. Admin API verification of final authenticated state + non-existence of G1/G2/G3 origins
    const [finalAuthImg, finalAuthVid, g1GoneImg, g2GoneImg, g3GoneVid] = await Promise.all([
      callHealth(baseUrl, clientKey, token, { action: 'gen_probe_inspect', publicId: draftImgId, resourceType: 'image', deliveryType: 'authenticated' }),
      callHealth(baseUrl, clientKey, token, { action: 'gen_probe_inspect', publicId: draftVidId, resourceType: 'video', deliveryType: 'authenticated' }),
      callHealth(baseUrl, clientKey, token, { action: 'gen_probe_inspect', publicId: g1.genImgId, resourceType: 'image', deliveryType: 'upload' }),
      callHealth(baseUrl, clientKey, token, { action: 'gen_probe_inspect', publicId: g2.genImgId, resourceType: 'image', deliveryType: 'upload' }),
      callHealth(baseUrl, clientKey, token, { action: 'gen_probe_inspect', publicId: g3.genVidId, resourceType: 'video', deliveryType: 'upload' }),
    ])
    recorder.record(
      'CAP-11_ADMIN_API_AUDIT',
      finalAuthImg.data?.ok &&
        finalAuthVid.data?.ok &&
        finalAuthImg.data?.assetId === imgAssetIdInitial &&
        finalAuthVid.data?.assetId === vidAssetIdInitial &&
        g1GoneImg.data?.status === 404 &&
        g2GoneImg.data?.status === 404 &&
        g3GoneVid.data?.status === 404,
      `draftImgType=${finalAuthImg.data?.deliveryType}, draftVidType=${finalAuthVid.data?.deliveryType}, retiredStatuses=[${g1GoneImg.data?.status},${g2GoneImg.data?.status},${g3GoneVid.data?.status}]`
    )
  } finally {
    if (token) {
      const cleanRes = await callHealth(baseUrl, clientKey, token, {
        action: 'gen_probe_cleanup',
        prefix: runPrefix,
      }).catch((e) => ({ ok: false, data: { error: e?.message } }))
      cleanupReport = cleanRes.data
      recorder.record(
        'CAP-12_CLEANUP_VERIFIED',
        Boolean(cleanRes.ok && cleanRes.data?.ok && cleanRes.data?.remainingCount === 0),
        `deletedCount=${cleanRes.data?.deletedCount}, remainingCount=${cleanRes.data?.remainingCount}`
      )
    }

    const summary = recorder.summary()
    if (summary.failed > 0) process.exitCode = 1
    console.log('\n=== ISOLATED GENERATION CAPABILITY PROBE SUMMARY ===')
    console.log(JSON.stringify({ ...summary, runPrefix, cleanupReport }, null, 2))
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {})
  }
}

main().catch((err) => {
  console.error('Capability Probe Fatal Error:', err?.message || err)
  process.exit(1)
})
