import { useCallback, useEffect, useState } from 'react'

// Module-level cache prevents duplicate temporary WebGL context probes (including under React StrictMode)
let cachedProbe = null

function detectWebGLAvailability() {
  if (cachedProbe) return cachedProbe

  if (typeof window === 'undefined' || typeof document === 'undefined') {
    cachedProbe = { supported: false, version: null, rendererHint: null }
    return cachedProbe
  }

  try {
    const canvas = document.createElement('canvas')
    const gl2 = canvas.getContext('webgl2', { powerPreference: 'high-performance' })
    const gl = gl2 || canvas.getContext('webgl', { powerPreference: 'high-performance' })
    if (!gl) {
      cachedProbe = { supported: false, version: null, rendererHint: null }
      return cachedProbe
    }

    let rendererHint = null
    try {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info')
      if (dbg) {
        rendererHint = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || null
      }
    } catch {
      rendererHint = null
    }

    // Release temporary probe context cleanly
    const loseExt = gl.getExtension('WEBGL_lose_context')
    if (loseExt) {
      loseExt.loseContext()
    }

    cachedProbe = {
      supported: true,
      version: gl2 ? 2 : 1,
      rendererHint,
    }
    return cachedProbe
  } catch {
    cachedProbe = { supported: false, version: null, rendererHint: null }
    return cachedProbe
  }
}

export function useWebGLSupport({ defer = false } = {}) {
  const [probe, setProbe] = useState(() => (defer ? cachedProbe : detectWebGLAvailability()))
  const [contextLost, setContextLost] = useState(false)
  const [runtimeFailed, setRuntimeFailed] = useState(false)

  useEffect(() => {
    if (defer || probe) return undefined
    let active = true
    const result = detectWebGLAvailability()
    const rafId = requestAnimationFrame(() => {
      if (active) {
        setProbe(result)
      }
    })
    return () => {
      active = false
      cancelAnimationFrame(rafId)
    }
  }, [defer, probe])

  const handleContextLost = useCallback(() => {
    setContextLost(true)
  }, [])

  const handleContextRestored = useCallback(() => {
    setContextLost(false)
  }, [])

  const handleRuntimeFailure = useCallback(() => {
    setRuntimeFailed(true)
  }, [])

  const resolvedSupported = probe ? probe.supported : true

  return {
    isSupported: resolvedSupported && !contextLost && !runtimeFailed,
    hasHardwareSupport: probe ? probe.supported : null,
    probeCompleted: Boolean(probe),
    webglVersion: probe?.version ?? null,
    rendererHint: probe?.rendererHint ?? null,
    contextLost,
    runtimeFailed,
    handleContextLost,
    handleContextRestored,
    handleRuntimeFailure,
  }
}
