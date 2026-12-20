const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-ksa-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS })
  }

  return new Response(
    JSON.stringify({
      ok: false,
      maintenance: true,
      endpoint: 'cloudinary-verify-asset',
      error: 'Studio CMS asset verification and publication transitions are paused during scheduled security maintenance.',
    }),
    {
      status: 503,
      headers: {
        ...CORS_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
      },
    }
  )
})
