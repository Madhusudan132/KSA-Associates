import { useCallback, useState } from 'react'

function detectWebGLAvailability() {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { supported: false, version: null, rendererHint: null }
  }

  try {
    const canvas = document.createElement('canvas')
    const gl2 = canvas.getContext('webgl2', { powerPreference: 'high-performance' })
    const gl = gl2 || canvas.getContext('webgl', { powerPreference: 'high-performance' })
    if (!gl) {
      return { supported: false, version: null, rendererHint: null }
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

    return {
      supported: true,
      version: gl2 ? 2 : 1,
      rendererHint,
    }
  } catch {
    return { supported: false, version: null, rendererHint: null }
  }
}

export function useWebGLSupport() {
  const [probe] = useState(() => detectWebGLAvailability())
  const [contextLost, setContextLost] = useState(false)
  const [runtimeFailed, setRuntimeFailed] = useState(false)

  const handleContextLost = useCallback(() => {
    setContextLost(true)
  }, [])

  const handleContextRestored = useCallback(() => {
    setContextLost(false)
  }, [])

  const handleRuntimeFailure = useCallback(() => {
    setRuntimeFailed(true)
  }, [])

  return {
    isSupported: probe.supported && !contextLost && !runtimeFailed,
    hasHardwareSupport: probe.supported,
    webglVersion: probe.version,
    rendererHint: probe.rendererHint,
    contextLost,
    runtimeFailed,
    handleContextLost,
    handleContextRestored,
    handleRuntimeFailure,
  }
}
