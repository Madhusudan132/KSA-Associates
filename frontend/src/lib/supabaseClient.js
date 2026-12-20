import { createClient } from '@supabase/supabase-js'

function cleanEnv(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function isValidSupabaseUrl(value) {
  if (!value || value.includes('your_project_url')) return false
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

const rawUrl = cleanEnv(import.meta.env.VITE_SUPABASE_URL)
const rawPublishableKey = cleanEnv(import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY)
const rawLegacyAnonKey = cleanEnv(import.meta.env.VITE_SUPABASE_ANON_KEY)
const activeKey = rawPublishableKey || rawLegacyAnonKey

const hasValidConfig = isValidSupabaseUrl(rawUrl) && activeKey.length > 10

export const supabase = hasValidConfig
  ? createClient(rawUrl, activeKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null

export function isSupabaseConfigured() {
  return Boolean(supabase)
}

export function getSupabaseConfigStatus() {
  return {
    configured: Boolean(supabase),
    hasValidUrl: isValidSupabaseUrl(rawUrl),
    keySource: rawPublishableKey
      ? 'VITE_SUPABASE_PUBLISHABLE_KEY'
      : rawLegacyAnonKey
        ? 'VITE_SUPABASE_ANON_KEY'
        : 'none',
  }
}
