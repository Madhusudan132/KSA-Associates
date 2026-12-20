/**
 * Dedicated Safe Recovery Script for Leftover Phase 12.6 Temporary Project
 * Target Project ID: 371a35e6-1603-47b9-a574-77cfbc683cc6
 * Expected Slug:     tmp-phase12-e2e-126-1797753805784
 *
 * Inspects DB records + Cloudinary assets via authorized admin session,
 * uses production fenced recovery (never manually clears active_publication_op_id),
 * removes unregistered/orphan uploads & authenticated/public copies, and
 * verifies all 6 post-recovery counts equal 0.
 */

import fs from 'node:fs'
import readline from 'node:readline'
import { createRequire } from 'node:module'
import {
  callEdgeWithTimeout,
  inspectAndCleanupVerifiedTempProject,
} from './e2eVisibilityHelpers.mjs'

const require = createRequire('D:/KSA-Associates/frontend/package.json')
const { createClient } = require('@supabase/supabase-js')

const TARGET_PROJECT_ID = '371a35e6-1603-47b9-a574-77cfbc683cc6'
const EXPECTED_SLUG = 'tmp-phase12-e2e-126-1797753805784'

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

async function main() {
  const env = loadEnvLocal()
  const baseUrl = (env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '')
  const clientKey = (env.VITE_SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_ANON_KEY || '').trim()

  const email = await promptLine('Studio Admin Email: ', false)
  const password = await promptLine('Studio Admin Password (hidden): ', true)

  const supabase = createClient(baseUrl, clientKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const callEdge = (tok, fn, body) =>
    callEdgeWithTimeout(fetch, baseUrl, clientKey, tok, fn, body, { timeoutMs: 70000 })

  try {
    const { data: authData, error: authErr } = await supabase.auth.signInWithPassword({
      email,
      password,
    })
    if (authErr || !authData?.session) {
      throw new Error(`Admin sign-in failed: ${authErr?.message || 'No session'}`)
    }
    const token = authData.session.access_token

    // Step 1: Authorized Pre-Recovery Inventory
    const [{ data: proj }, { data: media }, { data: ops }] = await Promise.all([
      supabase
        .from('projects')
        .select(
          'id, slug, publication_status, publication_generation, active_publication_op_id, active_publication_state, active_publication_expires_at'
        )
        .eq('id', TARGET_PROJECT_ID)
        .maybeSingle(),
      supabase
        .from('project_media')
        .select(
          'id, type, cloudinary_asset_id, cloudinary_public_id, draft_cloudinary_public_id, cloudinary_delivery_type, publication_generation, retired_public_ids'
        )
        .eq('project_id', TARGET_PROJECT_ID),
      supabase
        .from('project_publication_ops')
        .select('id, target_status, target_generation, status, lock_expires_at, created_at, error_message')
        .eq('project_id', TARGET_PROJECT_ID)
        .order('created_at', { ascending: false }),
    ])

    let preCloudinary = null
    if (proj) {
      if (proj.slug !== EXPECTED_SLUG) {
        throw new Error(`Safety abort: expected slug "${EXPECTED_SLUG}" but found "${proj.slug}".`)
      }
      const recRes = await callEdge(token, 'cloudinary-verify-asset', {
        action: 'reconcile_project',
        projectId: TARGET_PROJECT_ID,
        cleanupOrphans: false,
      })
      preCloudinary = recRes.data
    }

    console.log('\n=== PRE-RECOVERY AUTHORIZED INVENTORY ===')
    console.log(
      JSON.stringify(
        {
          project: proj,
          mediaCount: media?.length ?? 0,
          mediaRows: media || [],
          operationCount: ops?.length ?? 0,
          operations: ops || [],
          cloudinaryInventory: preCloudinary,
        },
        null,
        2
      )
    )

    // Step 2: Safe Fenced Recovery & Deletion
    const recoveryReport = await inspectAndCleanupVerifiedTempProject({
      supabase,
      callEdge: (fn, body) => callEdge(token, fn, body),
      projectId: TARGET_PROJECT_ID,
      requiredSlugPrefix: 'tmp-phase12-e2e-126-',
    })

    console.log('\n=== POST-RECOVERY CLEANUP REPORT ===')
    console.log(JSON.stringify(recoveryReport, null, 2))

    if (!recoveryReport.cleanupVerified) {
      process.exitCode = 1
    }
  } finally {
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {})
  }
}

main().catch((err) => {
  console.error('Recovery Fatal Error:', err?.message || err)
  process.exit(1)
})
