/**
 * Phase 12.5 — Comprehensive End-to-End Security & Media Workflow Verifier
 *
 * Tests against live Mumbai Supabase (vztdgecraxzzlkadboxy) + Cloudinary (psau0jgt):
 *  1. Anonymous requests rejected (401) across all 5 Edge Functions
 *  2. Unsupported MIME/extensions rejected (400)
 *  3. Oversized image (>25MB) & video (>100MB) rejected (400)
 *  4. Tampered upload response signature & cross-project public_id rejected (400)
 *  5. Authenticated admin real Image + Drawing + MP4 Video upload in Draft mode
 *  6. Direct unsigned Draft URLs (image & video) rejected (401) + hidden from public REST
 *  7. Authorized Draft preview URLs (image, video stream, video poster) return HTTP 200
 *  8. Cover selection & Gallery reordering atomic RPCs
 *  9. Publishing transitions assets to public `upload` delivery + visible via public REST + CDN 200
 * 10. Unpublishing transitions back to `authenticated` + hidden from public REST + checks old public URLs
 * 11. Media replacement cleans up previous asset + single media deletion cleans up asset
 * 12. Project deletion cleans up remaining image & video assets and DB rows
 *
 * Never stores credentials, never touches genuine studio data, always cleans up in finally.
 */

import fs from 'node:fs'
import readline from 'node:readline'
import { createRequire } from 'node:module'
import { normalizeVisibilitySyncResponse } from '../frontend/src/lib/visibilitySyncContract.js'
import {
  callEdgeWithTimeout,
  executePublishWithContract,
  executeUnpublishWithContract,
  inspectAndCleanupVerifiedTempProject,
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

async function callEdge(baseUrl, clientKey, accessToken, fnName, payload, timeoutMs = 70000) {
  return callEdgeWithTimeout(fetch, baseUrl, clientKey, accessToken, fnName, payload, { timeoutMs })
}

async function uploadBufferToCloudinary(buffer, fileName, mimeType, signed) {
  const form = new FormData()
  form.append('file', new Blob([buffer], { type: mimeType }), fileName)
  form.append('api_key', signed.apiKey)
  form.append('timestamp', String(signed.timestamp))
  form.append('signature', signed.signature)
  form.append('public_id', signed.publicId)
  form.append('type', signed.deliveryType)
  form.append('allowed_formats', signed.allowedFormats)
  if (signed.overwrite !== undefined) {
    form.append('overwrite', String(signed.overwrite))
  }

  const res = await fetch(signed.uploadUrl, { method: 'POST', body: form })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, ok: res.ok, data }
}

function makeRecorder() {
  const rows = []
  return {
    record(id, passed, detail) {
      rows.push({ id, status: passed ? 'PASS' : 'FAIL', passed: Boolean(passed), skipped: false, detail })
      console.log(`[${passed ? 'PASS' : 'FAIL'}] ${id}: ${detail}`)
    },
    skip(id, detail) {
      rows.push({ id, status: 'SKIP', passed: false, skipped: true, detail })
      console.log(`[SKIP] ${id}: ${detail}`)
    },
    summary() {
      const failed = rows.filter((r) => !r.passed && !r.skipped)
      const skipped = rows.filter((r) => r.skipped)
      const passed = rows.filter((r) => r.passed)
      return {
        total: rows.length,
        passed: passed.length,
        failed: failed.length,
        skipped: skipped.length,
        rows,
      }
    },
  }
}

async function main() {
  const env = loadEnvLocal()
  const baseUrl = (env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '')
  const clientKey = (env.VITE_SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_ANON_KEY || '').trim()

  const mp4Path = 'D:/Temp/ksa_e2e_clip.mp4'
  const img1Path = 'D:/KSA-Associates/frontend/public/images/services/architectural-design.webp'
  const img2Path = 'D:/KSA-Associates/frontend/public/images/services/working-drawings.webp'
  const img3Path = 'D:/KSA-Associates/frontend/public/images/sectors/residential.webp'

  if (!fs.existsSync(mp4Path)) {
    throw new Error(`Test video fixture missing: ${mp4Path}`)
  }

  const recorder = makeRecorder()

  // 1. Anonymous rejection across all 5 Edge Functions
  const anonStatuses = []
  for (const fn of [
    'cloudinary-health',
    'cloudinary-sign-upload',
    'cloudinary-verify-asset',
    'cloudinary-delivery-url',
    'cloudinary-delete-asset',
  ]) {
    const r = await callEdge(baseUrl, clientKey, null, fn, {})
    anonStatuses.push(`${fn}:${r.status}`)
  }
  recorder.record(
    'SEC-01_ANON_EDGE_REJECT',
    anonStatuses.every((s) => s.endsWith(':401')),
    anonStatuses.join(', ')
  )

  const email = await promptLine('Studio Admin Email: ', false)
  const password = await promptLine('Studio Admin Password (hidden): ', true)

  const supabase = createClient(baseUrl, clientKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const anonClient = createClient(baseUrl, clientKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  const PREV_ABORTED_TEMP_ID = '700b510e-9b1a-486e-b98d-e98d19d33d42'
  let tempProjectId = null
  const testSlug = `tmp-phase12-e2e-${Date.now()}`
  let fatalErrorMessage = ''
  const cleanupReports = []

  try {
    const { data: authData, error: authErr } = await supabase.auth.signInWithPassword({
      email,
      password,
    })
    if (authErr || !authData?.session) {
      throw new Error(`Admin sign-in failed: ${authErr?.message || 'No session'}`)
    }
    const token = authData.session.access_token
    const invokeBoundEdge = (fnName, payload) => callEdge(baseUrl, clientKey, token, fnName, payload)

    // Pre-flight check & cleanup for any leftover isolated temp project from previous aborted run
    const prevCleanup = await inspectAndCleanupVerifiedTempProject({
      supabase,
      callEdge: invokeBoundEdge,
      projectId: PREV_ABORTED_TEMP_ID,
    })
    cleanupReports.push(prevCleanup)
    console.log(
      `[PRE-CHECK] Previous aborted temp project ${PREV_ABORTED_TEMP_ID}: existed=${prevCleanup.existedBeforeCleanup}, remainingDbProjects=${prevCleanup.remainingDbProjects}, remainingDbMedia=${prevCleanup.remainingDbMedia}, remainingCloudinaryOrphans=${prevCleanup.remainingCloudinaryOrphans}`
    )

    // Create isolated temporary Draft project
    const { data: createdProj, error: createErr } = await supabase
      .from('projects')
      .insert({
        slug: testSlug,
        title: 'Temporary Phase 12 E2E Study',
        short_description: 'Isolated automated Cloudinary security and workflow verification project.',
        sector: 'Residential',
        project_status: 'Concept',
        publication_status: 'Draft',
        cover_image: {},
      })
      .select('id, slug, publication_status')
      .single()

    if (createErr || !createdProj?.id) {
      throw new Error(`Failed to create temp project: ${createErr?.message}`)
    }
    tempProjectId = createdProj.id
    recorder.record('PROJ-01_TEMP_DRAFT', true, `Created isolated Draft ${tempProjectId}`)

    // 2. Unsupported file rejection (SVG & text)
    const svgReject = await callEdge(baseUrl, clientKey, token, 'cloudinary-sign-upload', {
      projectId: tempProjectId,
      mediaType: 'Image',
      fileName: 'exploit.svg',
      mimeType: 'image/svg+xml',
      fileSizeBytes: 1024,
    })
    const txtReject = await callEdge(baseUrl, clientKey, token, 'cloudinary-sign-upload', {
      projectId: tempProjectId,
      mediaType: 'Video',
      fileName: 'notes.txt',
      mimeType: 'text/plain',
      fileSizeBytes: 512,
    })
    recorder.record(
      'SEC-02_UNSUPPORTED_FILES',
      svgReject.status === 400 && txtReject.status === 400,
      `svg=${svgReject.status}, txt=${txtReject.status}`
    )

    // 3. Oversized file rejection
    const bigImgReject = await callEdge(baseUrl, clientKey, token, 'cloudinary-sign-upload', {
      projectId: tempProjectId,
      mediaType: 'Image',
      fileName: 'huge.jpg',
      mimeType: 'image/jpeg',
      fileSizeBytes: 10 * 1024 * 1024 + 1,
    })
    const bigVidReject = await callEdge(baseUrl, clientKey, token, 'cloudinary-sign-upload', {
      projectId: tempProjectId,
      mediaType: 'Video',
      fileName: 'huge.mp4',
      mimeType: 'video/mp4',
      fileSizeBytes: 100 * 1024 * 1024 + 1,
    })
    recorder.record(
      'SEC-03_OVERSIZED_FILES',
      bigImgReject.status === 400 && bigVidReject.status === 400,
      `img>10MB=${bigImgReject.status}, vid>100MB=${bigVidReject.status}`
    )

    // 4. Upload real Draft Image, Drawing, and MP4 Video
    const imgBuf1 = fs.readFileSync(img1Path)
    const imgBuf2 = fs.readFileSync(img2Path)
    const imgBuf3 = fs.readFileSync(img3Path)
    const vidBuf = fs.readFileSync(mp4Path)

    async function uploadAndVerify(buf, name, mime, mediaType) {
      const signRes = await callEdge(baseUrl, clientKey, token, 'cloudinary-sign-upload', {
        projectId: tempProjectId,
        mediaType,
        fileName: name,
        mimeType: mime,
        fileSizeBytes: buf.length,
      })
      if (!signRes.ok) {
        throw new Error(`sign-upload failed (${signRes.status}): ${JSON.stringify(signRes.data)}`)
      }
      const up = await uploadBufferToCloudinary(buf, name, mime, signRes.data)
      if (!up.ok) {
        throw new Error(`Cloudinary upload failed (${up.status}): ${JSON.stringify(up.data)}`)
      }
      return { sign: signRes.data, up: up.data }
    }

    const plate1 = await uploadAndVerify(imgBuf1, 'pavilion.webp', 'image/webp', 'Image')
    const plate2 = await uploadAndVerify(imgBuf2, 'plan.webp', 'image/webp', 'Architectural Drawing')
    const plate3Vid = await uploadAndVerify(vidBuf, 'walkthrough.mp4', 'video/mp4', 'Video')

    // 5. Tampered signature & cross-project public_id rejection BEFORE valid save
    const badSig = plate1.up.signature.slice(0, -1) + (plate1.up.signature.endsWith('0') ? '1' : '0')
    const tamperSigRes = await callEdge(baseUrl, clientKey, token, 'cloudinary-verify-asset', {
      action: 'verify_and_save',
      projectId: tempProjectId,
      publicId: plate1.up.public_id,
      version: plate1.up.version,
      cloudinarySignature: badSig,
      mediaType: 'Image',
    })
    const crossScopeRes = await callEdge(baseUrl, clientKey, token, 'cloudinary-verify-asset', {
      action: 'verify_and_save',
      projectId: tempProjectId,
      publicId: `ksa/projects/00000000-0000-0000-0000-000000000000/spoof`,
      version: plate1.up.version,
      cloudinarySignature: plate1.up.signature,
      mediaType: 'Image',
    })
    recorder.record(
      'SEC-04_TAMPER_REJECT',
      tamperSigRes.status === 400 && crossScopeRes.status === 400,
      `tamperSig=${tamperSigRes.status}, crossScope=${crossScopeRes.status}`
    )

    // Register valid assets
    const save1 = await callEdge(baseUrl, clientKey, token, 'cloudinary-verify-asset', {
      action: 'verify_and_save',
      projectId: tempProjectId,
      publicId: plate1.up.public_id,
      version: plate1.up.version,
      cloudinarySignature: plate1.up.signature,
      mediaType: 'Image',
      alt: 'Pavilion exterior render',
      caption: 'Exterior perspective',
    })
    const save2 = await callEdge(baseUrl, clientKey, token, 'cloudinary-verify-asset', {
      action: 'verify_and_save',
      projectId: tempProjectId,
      publicId: plate2.up.public_id,
      version: plate2.up.version,
      cloudinarySignature: plate2.up.signature,
      mediaType: 'Architectural Drawing',
      alt: 'Ground floor plan CAD plate',
      caption: 'Ground floor plan',
    })
    const save3Vid = await callEdge(baseUrl, clientKey, token, 'cloudinary-verify-asset', {
      action: 'verify_and_save',
      projectId: tempProjectId,
      publicId: plate3Vid.up.public_id,
      version: plate3Vid.up.version,
      cloudinarySignature: plate3Vid.up.signature,
      mediaType: 'Video',
      alt: 'Walkthrough video clip',
      caption: 'Spatial walkthrough',
    })

    const m1 = save1.data?.media
    const m2 = save2.data?.media
    const m3 = save3Vid.data?.media
    recorder.record(
      'UPLOAD-01_DRAFT_AUTH_ASSETS',
      Boolean(
        m1?.id &&
          m2?.id &&
          m3?.id &&
          m1.cloudinary_delivery_type === 'authenticated' &&
          m2.cloudinary_delivery_type === 'authenticated' &&
          m3.cloudinary_delivery_type === 'authenticated'
      ),
      `Image=${m1?.cloudinary_delivery_type}, Drawing=${m2?.cloudinary_delivery_type}, Video=${m3?.cloudinary_delivery_type}`
    )

    // 6. Draft privacy: hidden from public REST + unsigned CDN URLs rejected (401)
    const { data: anonDraftRows } = await anonClient
      .from('projects')
      .select('id')
      .eq('slug', testSlug)
    const unsignedImgFetch = await safeFetchValidatedUrl(fetch, m1?.url, 'unsignedImg')
    const unsignedVidFetch = await safeFetchValidatedUrl(fetch, m3?.url, 'unsignedVid')
    recorder.record(
      'SEC-05_DRAFT_PRIVACY',
      Array.isArray(anonDraftRows) &&
        anonDraftRows.length === 0 &&
        !unsignedImgFetch.skippedFetch &&
        !unsignedImgFetch.ok &&
        !unsignedVidFetch.skippedFetch &&
        !unsignedVidFetch.ok,
      `anonRows=${anonDraftRows?.length}, unsignedImgHTTP=${unsignedImgFetch.status ?? unsignedImgFetch.reason}, unsignedVidHTTP=${unsignedVidFetch.status ?? unsignedVidFetch.reason}`
    )

    // 7. Authorized Draft preview URLs succeed (HTTP 200)
    const deliveryRes = await callEdge(baseUrl, clientKey, token, 'cloudinary-delivery-url', {
      projectId: tempProjectId,
    })
    const signedImgFetch = await safeFetchValidatedUrl(
      fetch,
      deliveryRes.data?.mediaUrls?.[m1.id]?.fullUrl,
      'signedImg'
    )
    const signedVidFetch = await safeFetchValidatedUrl(
      fetch,
      deliveryRes.data?.mediaUrls?.[m3.id]?.fullUrl,
      'signedVid'
    )
    const signedPosterFetch = await safeFetchValidatedUrl(
      fetch,
      deliveryRes.data?.mediaUrls?.[m3.id]?.posterUrl,
      'signedPoster'
    )
    recorder.record(
      'DRAFT-01_SIGNED_PREVIEW',
      deliveryRes.ok && signedImgFetch.ok && signedVidFetch.ok && signedPosterFetch.ok,
      `signedImg=${signedImgFetch.status ?? signedImgFetch.reason}, signedVid=${signedVidFetch.status ?? signedVidFetch.reason}, signedPoster=${signedPosterFetch.status ?? signedPosterFetch.reason}`
    )

    // 8. Cover selection & Gallery reordering
    const { data: coverRes, error: coverErr } = await supabase.rpc('set_project_cover_media', {
      p_project_id: tempProjectId,
      p_media_id: m2.id,
    })
    const { data: reorderRes, error: reorderErr } = await supabase.rpc('reorder_project_media', {
      p_project_id: tempProjectId,
      p_media_ids: [m2.id, m3.id, m1.id],
    })
    recorder.record(
      'CMS-01_COVER_AND_REORDER',
      !coverErr &&
        coverRes?.coverImage?.source_media_id === m2.id &&
        !reorderErr &&
        reorderRes?.count === 3,
      `coverMedia=${coverRes?.coverImage?.source_media_id}, reordered=${reorderRes?.count}`
    )

    // 9–10g. Contract-validated 3-Generation Lifecycle:
    //   Draft -> Published G1 -> Draft -> Published G2 -> Draft -> Published G3 -> Draft
    const invokeBound = (fnName, payload) => callEdge(baseUrl, clientKey, token, fnName, payload)
    const fetchAnonProjectSingle = async (slug) => {
      const { data } = await anonClient
        .from('projects')
        .select('id, publication_status, cover_image, media:project_media(id, url, poster_url, cloudinary_delivery_type, cloudinary_version)')
        .eq('slug', slug)
        .maybeSingle()
      return data
    }
    const fetchAnonProjectRows = async (slug) => {
      const { data } = await anonClient.from('projects').select('id').eq('slug', slug)
      return data
    }
    const verifyAssetIdsMatch = async (expectedMap) => {
      const { data: adminMedia } = await supabase
        .from('project_media')
        .select('id, cloudinary_asset_id, cloudinary_public_id, draft_cloudinary_public_id, publication_generation, sort_order')
        .eq('project_id', tempProjectId)
        .order('sort_order', { ascending: true })
      const byId = new Map((adminMedia || []).map((r) => [r.id, r]))
      const stable = [m1.id, m2.id, m3.id].every(
        (id) => byId.get(id)?.cloudinary_asset_id && byId.get(id).cloudinary_asset_id === expectedMap[id]
      )
      return { stable, rows: adminMedia || [], byId }
    }

    const expectedAssetIds = {
      [m1.id]: m1.cloudinary_asset_id,
      [m2.id]: m2.cloudinary_asset_id,
      [m3.id]: m3.cloudinary_asset_id,
    }
    const mediaIds = { imageId: m1.id, drawingId: m2.id, videoId: m3.id }

    const pubG1 = await executePublishWithContract({
      callEdge: invokeBound,
      fetchAnonProject: fetchAnonProjectSingle,
      fetchUrl: fetch,
      projectId: tempProjectId,
      testSlug,
      mediaIds,
    })
    const g1AssetCheck = await verifyAssetIdsMatch(expectedAssetIds)
    const g1Pass =
      pubG1.passed &&
      pubG1.contract?.publicationGeneration === 1 &&
      Boolean(pubG1.contract?.generationToken) &&
      g1AssetCheck.stable
    recorder.record(
      'PUB-01_GENERATION1_PUBLISH',
      g1Pass,
      `${pubG1.detail}, gen=${pubG1.contract?.publicationGeneration}, assetIdsStable=${g1AssetCheck.stable}`
    )

    if (!g1Pass) {
      recorder.skip('SEC-06_G1_UNPUBLISH_LOCKDOWN', 'Skipped: prerequisite PUB-01_GENERATION1_PUBLISH failed.')
      recorder.skip('DRAFT-02_POST_UNPUBLISH_PREVIEW', 'Skipped: prerequisite SEC-06_G1_UNPUBLISH_LOCKDOWN did not run.')
      recorder.skip('PUB-02_GENERATION2_PUBLISH', 'Skipped: prerequisite PUB-01_GENERATION1_PUBLISH failed.')
      recorder.skip('FAILOVER-01_IDEMPOTENT_SYNC', 'Skipped: prerequisite PUB-02_GENERATION2_PUBLISH did not pass.')
      recorder.skip('SEC-07_G2_UNPUBLISH_LOCKDOWN', 'Skipped: prerequisite PUB-02_GENERATION2_PUBLISH did not pass.')
      recorder.skip('PUB-03_GENERATION3_AND_RETIRE_AUDIT', 'Skipped: prerequisite SEC-07_G2_UNPUBLISH_LOCKDOWN did not pass.')
      recorder.skip('CMS-02_COVER_AND_ORDER_PRESERVED', 'Skipped: generation lifecycle did not finish cleanly.')
    } else {
      const unpubG1 = await executeUnpublishWithContract({
        callEdge: invokeBound,
        fetchAnonProjectList: fetchAnonProjectRows,
        fetchUrl: fetch,
        projectId: tempProjectId,
        testSlug,
        prevUrls: pubG1.urls,
        onWaitLog: (msg) => console.log(`  ${msg}`),
      })
      recorder.record('SEC-06_G1_UNPUBLISH_LOCKDOWN', unpubG1.passed, unpubG1.detail)

      const postUnpubDelivery = await invokeBound('cloudinary-delivery-url', { projectId: tempProjectId })
      const [postUnpubImg, postUnpubVid] = await Promise.all([
        safeFetchValidatedUrl(fetch, postUnpubDelivery.data?.mediaUrls?.[m1.id]?.fullUrl, 'postUnpubImg'),
        safeFetchValidatedUrl(fetch, postUnpubDelivery.data?.mediaUrls?.[m3.id]?.fullUrl, 'postUnpubVid'),
      ])
      recorder.record(
        'DRAFT-02_POST_UNPUBLISH_PREVIEW',
        postUnpubDelivery.ok && postUnpubImg.ok && postUnpubVid.ok,
        `signedImg=${postUnpubImg.status ?? postUnpubImg.reason}, signedVid=${postUnpubVid.status ?? postUnpubVid.reason}`
      )

      // Publish Generation 2 + verify ALL retired G1 URLs remain inaccessible
      const pubG2 = await executePublishWithContract({
        callEdge: invokeBound,
        fetchAnonProject: fetchAnonProjectSingle,
        fetchUrl: fetch,
        projectId: tempProjectId,
        testSlug,
        mediaIds,
      })
      const g2AssetCheck = await verifyAssetIdsMatch(expectedAssetIds)
      const retiredG1Checks = await Promise.all(
        pubG1.urls.map((u) => safeFetchValidatedUrl(fetch, u.url, `retG1_${u.label}`))
      )
      const retiredG1Blocked = retiredG1Checks.every((c) => !c.skippedFetch && !c.ok)
      const g2DistinctFromG1 =
        pubG2.contract?.generationToken &&
        pubG2.contract.generationToken !== pubG1.contract?.generationToken &&
        pubG2.urls.every((u, idx) => u.url !== pubG1.urls[idx]?.url)

      const g2Pass =
        pubG2.passed &&
        pubG2.contract?.publicationGeneration === 2 &&
        g2DistinctFromG1 &&
        g2AssetCheck.stable &&
        retiredG1Blocked

      recorder.record(
        'PUB-02_GENERATION2_PUBLISH',
        g2Pass,
        `${pubG2.detail}, gen=${pubG2.contract?.publicationGeneration}, distinctToken=${g2DistinctFromG1}, assetIdsStable=${g2AssetCheck.stable}, retiredG1Blocked=${retiredG1Blocked}`
      )

      if (!g2Pass) {
        recorder.skip('FAILOVER-01_IDEMPOTENT_SYNC', 'Skipped: prerequisite PUB-02_GENERATION2_PUBLISH did not pass.')
        recorder.skip('SEC-07_G2_UNPUBLISH_LOCKDOWN', 'Skipped: prerequisite PUB-02_GENERATION2_PUBLISH did not pass.')
        recorder.skip('PUB-03_GENERATION3_AND_RETIRE_AUDIT', 'Skipped: prerequisite SEC-07_G2_UNPUBLISH_LOCKDOWN did not run.')
        recorder.skip('CMS-02_COVER_AND_ORDER_PRESERVED', 'Skipped: G2 did not pass.')
      } else {
        // Idempotent repeat Published sync must NOT bump generation to 3
        const rawIdem = await invokeBound('cloudinary-verify-asset', {
          action: 'sync_visibility',
          projectId: tempProjectId,
          targetStatus: 'Published',
        })
        const idemContract = normalizeVisibilitySyncResponse({
          httpStatus: rawIdem.status,
          httpOk: rawIdem.ok,
          data: rawIdem.data,
          targetStatus: 'Published',
          timedOut: rawIdem.timedOut,
          transportError: rawIdem.transportError,
        })
        const anonIdemProj = idemContract.isPublished ? await fetchAnonProjectSingle(testSlug) : null
        const idemImgProbe = await safeFetchValidatedUrl(
          fetch,
          anonIdemProj?.media?.find((x) => x.id === m1.id)?.url,
          'idemImg'
        )
        recorder.record(
          'FAILOVER-01_IDEMPOTENT_SYNC',
          idemContract.isPublished &&
            idemContract.publicationGeneration === 2 &&
            anonIdemProj?.publication_status === 'Published' &&
            idemImgProbe.ok,
          `outcome=${idemContract.outcome}, gen=${idemContract.publicationGeneration}, idempotent=${idemContract.idempotent}, imgHTTP=${idemImgProbe.status ?? idemImgProbe.reason}`
        )

        const unpubG2 = await executeUnpublishWithContract({
          callEdge: invokeBound,
          fetchAnonProjectList: fetchAnonProjectRows,
          fetchUrl: fetch,
          projectId: tempProjectId,
          testSlug,
          prevUrls: pubG2.urls,
          onWaitLog: (msg) => console.log(`  ${msg}`),
        })
        const g2Signed = await invokeBound('cloudinary-delivery-url', { projectId: tempProjectId })
        const g2SignedImg = await safeFetchValidatedUrl(
          fetch,
          g2Signed.data?.mediaUrls?.[m1.id]?.fullUrl,
          'g2SignedImg'
        )
        recorder.record(
          'SEC-07_G2_UNPUBLISH_LOCKDOWN',
          unpubG2.passed && g2Signed.ok && g2SignedImg.ok,
          `${unpubG2.detail}, signedDraftImg=${g2SignedImg.status ?? g2SignedImg.reason}`
        )

        if (!unpubG2.passed) {
          recorder.skip('PUB-03_GENERATION3_AND_RETIRE_AUDIT', 'Skipped: prerequisite SEC-07_G2_UNPUBLISH_LOCKDOWN did not verify.')
          recorder.skip('CMS-02_COVER_AND_ORDER_PRESERVED', 'Skipped: G2 unpublish did not verify.')
        } else {
          // Publish Generation 3 + confirm G1 + G2 URLs remain inaccessible + clean revert G3 -> Draft
          const pubG3 = await executePublishWithContract({
            callEdge: invokeBound,
            fetchAnonProject: fetchAnonProjectSingle,
            fetchUrl: fetch,
            projectId: tempProjectId,
            testSlug,
            mediaIds,
          })
          const g3AssetCheck = await verifyAssetIdsMatch(expectedAssetIds)
          const priorRetiredChecks = await Promise.all(
            [...pubG1.urls, ...pubG2.urls].map((u) =>
              safeFetchValidatedUrl(fetch, u.url, `retired_${u.label}`)
            )
          )
          const allPriorRetiredBlocked = priorRetiredChecks.every((c) => !c.skippedFetch && !c.ok)
          const g3Distinct =
            pubG3.contract?.publicationGeneration === 3 &&
            pubG3.contract?.generationToken !== pubG1.contract?.generationToken &&
            pubG3.contract?.generationToken !== pubG2.contract?.generationToken

          const unpubG3 = pubG3.passed
            ? await executeUnpublishWithContract({
                callEdge: invokeBound,
                fetchAnonProjectList: fetchAnonProjectRows,
                fetchUrl: fetch,
                projectId: tempProjectId,
                testSlug,
                prevUrls: pubG3.urls,
                onWaitLog: (msg) => console.log(`  ${msg}`),
              })
            : { passed: false, detail: 'skipped_g3_revert' }

          recorder.record(
            'PUB-03_GENERATION3_AND_RETIRE_AUDIT',
            pubG3.passed && g3Distinct && g3AssetCheck.stable && allPriorRetiredBlocked && unpubG3.passed,
            `${pubG3.detail}, gen=${pubG3.contract?.publicationGeneration}, assetIdsStable=${g3AssetCheck.stable}, priorRetiredBlocked=${allPriorRetiredBlocked}(count=${priorRetiredChecks.length}), cleanRevertG3=${unpubG3.passed}`
          )

          const { data: postCyclesProj } = await supabase
            .from('projects')
            .select('id, cover_image, publication_status, publication_generation')
            .eq('id', tempProjectId)
            .single()
          const orderCheck = await verifyAssetIdsMatch(expectedAssetIds)
          const preservedOrderIds = orderCheck.rows.map((r) => r.id)
          const coverPreserved = postCyclesProj?.cover_image?.source_media_id === m2.id
          const orderPreserved =
            preservedOrderIds[0] === m2.id &&
            preservedOrderIds[1] === m3.id &&
            preservedOrderIds[2] === m1.id

          recorder.record(
            'CMS-02_COVER_AND_ORDER_PRESERVED',
            coverPreserved && orderPreserved && postCyclesProj?.publication_status === 'Draft',
            `coverMedia=${postCyclesProj?.cover_image?.source_media_id}, order=${preservedOrderIds.join(',')}, gen=${postCyclesProj?.publication_generation}`
          )
        }
      }
    }

    // Ensure Draft visibility before media replacement / deletion tests in case an earlier step left it Published
    await callEdge(baseUrl, clientKey, token, 'cloudinary-verify-asset', {
      action: 'sync_visibility',
      projectId: tempProjectId,
      targetStatus: 'Draft',
    }).catch(() => {})

    // 10d. Orphan asset reconciliation (simulate dropped network connection after signed upload before verify_and_save)
    const orphanUpload = await uploadAndVerify(imgBuf3, 'orphan-dropped.webp', 'image/webp', 'Image')
    const reconcileRes = await callEdge(baseUrl, clientKey, token, 'cloudinary-verify-asset', {
      action: 'reconcile_project',
      projectId: tempProjectId,
      cleanupOrphans: true,
    })
    recorder.record(
      'RECONCILE-01_ORPHAN_RECOVERY',
      reconcileRes.ok &&
        reconcileRes.data?.orphanCount >= 1 &&
        reconcileRes.data?.orphanedAssets?.some(
          (o) => o.publicId === orphanUpload.up.public_id && o.deleted === true
        ),
      `orphanCount=${reconcileRes.data?.orphanCount}, cleaned=${reconcileRes.data?.orphanedAssets?.length}`
    )

    // 11. Media replacement (replace m1 with imgBuf3) & single media deletion (delete m1)
    const plate3 = await uploadAndVerify(imgBuf3, 'replacement.webp', 'image/webp', '3D Render')
    const replaceRes = await callEdge(baseUrl, clientKey, token, 'cloudinary-verify-asset', {
      action: 'verify_and_save',
      projectId: tempProjectId,
      publicId: plate3.up.public_id,
      version: plate3.up.version,
      cloudinarySignature: plate3.up.signature,
      mediaType: '3D Render',
      replaceMediaId: m1.id,
      alt: 'Replaced 3D render',
      caption: 'Evening perspective',
    })
    const delMediaRes = await callEdge(baseUrl, clientKey, token, 'cloudinary-delete-asset', {
      action: 'delete_media',
      projectId: tempProjectId,
      mediaId: m1.id,
    })
    recorder.record(
      'MEDIA-01_REPLACE_AND_DELETE',
      replaceRes.ok && replaceRes.data?.replaced === true && delMediaRes.ok && delMediaRes.data?.deleted === true,
      `replaced=${replaceRes.data?.replaced}, deleted=${delMediaRes.data?.deleted}`
    )

    // 12. Delete Draft project & remaining assets (m2 drawing + m3 video + cover)
    const delProjRes = await callEdge(baseUrl, clientKey, token, 'cloudinary-delete-asset', {
      action: 'delete_project',
      projectId: tempProjectId,
    })
    if (delProjRes.ok && delProjRes.data?.deleted === true) {
      tempProjectId = null
    }
    const { data: leftoverProj } = await supabase
      .from('projects')
      .select('id')
      .eq('slug', testSlug)
    recorder.record(
      'CLEANUP-01_PROJECT_AND_ASSETS',
      delProjRes.ok && delProjRes.data?.deleted === true && Array.isArray(leftoverProj) && leftoverProj.length === 0,
      `deletedAssets=${delProjRes.data?.deletedAssetsCount}, remainingRows=${leftoverProj?.length}`
    )

  } catch (runErr) {
    fatalErrorMessage = runErr?.message || String(runErr)
    console.error('E2E Fatal Error:', fatalErrorMessage)
    process.exitCode = 1
  } finally {
    if (tempProjectId) {
      try {
        const { data: sess } = await supabase.auth.getSession()
        const tok = sess?.session?.access_token
        if (tok) {
          const tempCleanup = await inspectAndCleanupVerifiedTempProject({
            supabase,
            callEdge: (fnName, payload) => callEdge(baseUrl, clientKey, tok, fnName, payload),
            projectId: tempProjectId,
          })
          cleanupReports.push(tempCleanup)
        }
      } catch (cleanupErr) {
        console.error(`Cleanup warning for temp project ${tempProjectId}:`, cleanupErr?.message || cleanupErr)
      }
    }

    const summary = recorder.summary()
    if (summary.failed > 0 || fatalErrorMessage) {
      process.exitCode = 1
    }
    console.log('\n=== PHASE 12.5 E2E VERIFICATION SUMMARY ===')
    console.log(
      JSON.stringify(
        {
          ...summary,
          fatalError: fatalErrorMessage || null,
          cleanupReports,
        },
        null,
        2
      )
    )
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {})
  }
}

main().catch((err) => {
  console.error('E2E Unhandled Fatal Error:', err?.message || err)
  process.exit(1)
})
