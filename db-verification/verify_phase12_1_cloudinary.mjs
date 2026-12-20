/**
 * Phase 12.1 — Live Cloudinary Connectivity & Draft-Protection Verifier
 *
 * Interactive local check for KSA Associates (vztdgecraxzzlkadboxy).
 * - Prompts interactively for studio administrator email & password (never stored or printed).
 * - Verifies unauthenticated (401) vs active administrator authorization (200).
 * - Invokes `cloudinary-health` with `{ probeDraftProtection: true }` to verify:
 *     1. Cloudinary Admin API ping
 *     2. Authenticated-type image upload support on current Cloudinary plan
 *     3. Unsigned direct CDN URL blocking vs signed delivery URL access
 *     4. Visibility transition (`authenticated` <-> `upload`) & temporary probe cleanup
 * - Signs out immediately in `finally`.
 */

import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { createRequire } from 'node:module'

const require = createRequire('D:/KSA-Associates/frontend/package.json')
const { createClient } = require('@supabase/supabase-js')

function loadEnvLocal() {
  const envPath = path.resolve('D:/KSA-Associates/frontend/.env.local')
  const raw = fs.readFileSync(envPath, 'utf8')
  const vals = {}
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '')
    vals[key] = val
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

    let value = ''
    const onData = (char) => {
      if (char === '\r' || char === '\n' || char === '\u0004') {
        stdin.setRawMode(false)
        stdin.pause()
        stdin.removeListener('data', onData)
        process.stdout.write('\n')
        resolve(value)
      } else if (char === '\u0003') {
        stdin.setRawMode(false)
        process.stdout.write('\nAborted.\n')
        process.exit(130)
      } else if (char === '\u007f' || char === '\b') {
        if (value.length > 0) value = value.slice(0, -1)
      } else {
        value += char
      }
    }
    stdin.on('data', onData)
  })
}

async function main() {
  const env = loadEnvLocal()
  const supabaseUrl = (env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '')
  const clientKey = (env.VITE_SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_ANON_KEY || '').trim()

  if (!supabaseUrl || !clientKey) {
    console.error('Missing VITE_SUPABASE_URL or publishable key in frontend/.env.local')
    process.exit(1)
  }

  console.log('Target Supabase:', supabaseUrl)
  console.log('Expected Cloud Name:', env.VITE_CLOUDINARY_CLOUD_NAME || '(unset)')

  // 1. Verify unauthenticated rejection
  const anonRes = await fetch(`${supabaseUrl}/functions/v1/cloudinary-health`, {
    method: 'POST',
    headers: { apikey: clientKey, 'Content-Type': 'application/json' },
    body: '{}',
  })
  console.log('Unauthenticated HTTP status:', anonRes.status, '(expected 401)')
  if (anonRes.status !== 401) {
    console.error('Security check failed: cloudinary-health accepted unauthenticated call.')
    process.exit(1)
  }

  const email = await promptLine('Studio Admin Email: ', false)
  const password = await promptLine('Studio Admin Password (hidden): ', true)

  if (!email || !password) {
    console.error('Email and password are required.')
    process.exit(1)
  }

  const supabase = createClient(supabaseUrl, clientKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  try {
    const { data: signInData, error: signInError } = await supabase.auth.signInWithPassword({
      email,
      password,
    })

    if (signInError || !signInData?.session) {
      console.error('Sign-in failed:', signInError?.message || 'No session returned')
      process.exit(1)
    }

    const { data: isAdmin, error: isAdminErr } = await supabase.rpc('is_admin')
    console.log('public.is_admin():', isAdmin, isAdminErr ? `error=${isAdminErr.message}` : '')
    if (isAdminErr || isAdmin !== true) {
      console.error('Signed-in account is not an active administrator.')
      process.exit(1)
    }

    const healthRes = await fetch(`${supabaseUrl}/functions/v1/cloudinary-health`, {
      method: 'POST',
      headers: {
        apikey: clientKey,
        Authorization: `Bearer ${signInData.session.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ probeDraftProtection: true }),
    })

    const body = await healthRes.json().catch(() => ({}))
    console.log('\n=== PHASE 12.1 CLOUDINARY CAPABILITY RESULT ===')
    console.log('Edge Function HTTP Status:', healthRes.status)
    console.log(JSON.stringify(body, null, 2))
  } finally {
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {})
  }
}

main().catch((err) => {
  console.error('Verification error:', err?.message || err)
  process.exit(1)
})
