import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react'
import { useAdaptiveQuality } from '../../hooks/useAdaptiveQuality'
import { useReducedMotion } from '../../hooks/useReducedMotion'
import { useWebGLSupport } from '../../hooks/useWebGLSupport'
import ArchitectureAnnotations from './ArchitectureAnnotations'
import ArchitectureErrorBoundary from './ArchitectureErrorBoundary'
import ArchitectureFallback from './ArchitectureFallback'

const LazyArchitectureScene = lazy(() => import('./ArchitectureScene'))

export default function ArchitectureExperience({
  variant = 'assembled',
  scrollStateRef = null,
  invalidateRef = null,
  stageProgressRef = null,
  onCapabilityChange = null,
  onModelReady = null,
  className = '',
}) {
  const containerRef = useRef(null)
  const devTelemetryRef = useRef(null)
  const annotationsRef = useRef(null)
  const progressBarRef = useRef(null)
  const progressWrapRef = useRef(null)
  const stageTextRef = useRef(null)

  const reducedMotion = useReducedMotion()
  const quality = useAdaptiveQuality(containerRef)
  const [hasFirstFrame, setHasFirstFrame] = useState(false)
  const [sceneActivated, setSceneActivated] = useState(false)

  const requiresInteractionFor3D =
    quality.isMobile ||
    quality.tier === 'low' ||
    (typeof navigator !== 'undefined' && navigator.connection?.saveData === true)

  // Defer temporary WebGL context probe until scene activation is permitted (avoids synchronous mobile startup probe)
  const webgl = useWebGLSupport({ defer: reducedMotion || (requiresInteractionFor3D && !sceneActivated) })
  const shouldUseWebGL = !reducedMotion && webgl.isSupported

  useEffect(() => {
    if (reducedMotion || !webgl.isSupported || sceneActivated || typeof window === 'undefined') {
      return undefined
    }

    if (!requiresInteractionFor3D) {
      let innerRaf = 0
      const outerRaf = requestAnimationFrame(() => {
        innerRaf = requestAnimationFrame(() => {
          setSceneActivated(true)
        })
      })
      return () => {
        cancelAnimationFrame(outerRaf)
        cancelAnimationFrame(innerRaf)
      }
    }

    const activateOnIntent = () => {
      setSceneActivated(true)
    }

    const handleScroll = () => {
      if (window.scrollY > 12) {
        setSceneActivated(true)
      }
    }

    window.addEventListener('pointerdown', activateOnIntent, { passive: true, once: true })
    window.addEventListener('touchstart', activateOnIntent, { passive: true, once: true })
    window.addEventListener('keydown', activateOnIntent, { passive: true, once: true })
    window.addEventListener('wheel', activateOnIntent, { passive: true, once: true })
    window.addEventListener('scroll', handleScroll, { passive: true })

    return () => {
      window.removeEventListener('pointerdown', activateOnIntent)
      window.removeEventListener('touchstart', activateOnIntent)
      window.removeEventListener('keydown', activateOnIntent)
      window.removeEventListener('wheel', activateOnIntent)
      window.removeEventListener('scroll', handleScroll)
    }
  }, [reducedMotion, requiresInteractionFor3D, sceneActivated, webgl.isSupported])

  useEffect(() => {
    if (shouldUseWebGL && sceneActivated && typeof window !== 'undefined' && typeof performance !== 'undefined') {
      if (window.__KSA_ARCH_MOUNT_MS__ == null) {
        window.__KSA_ARCH_MOUNT_MS__ = performance.now()
      }
    }
  }, [sceneActivated, shouldUseWebGL])

  useEffect(() => {
    if (typeof onCapabilityChange === 'function') {
      onCapabilityChange({
        shouldUseWebGL,
        reducedMotion,
        webglSupported: webgl.isSupported,
        hasFirstFrame,
      })
    }
  }, [hasFirstFrame, onCapabilityChange, reducedMotion, shouldUseWebGL, webgl.isSupported])

  const handleFirstFrame = useCallback(() => {
    setHasFirstFrame(true)
  }, [])

  const handleFrameUpdate = useCallback(
    ({ progress, timeline, projected, width, height, layoutDirty }) => {
      if (annotationsRef.current) {
        annotationsRef.current.update({
          projected,
          opacity: timeline.annotationOpacity,
          width,
          height,
          stageLabel: timeline.stage.label,
          progress,
          layoutDirty,
        })
      }

      if (progressWrapRef.current) {
        const active = progress > 0.015 && progress < 0.985
        progressWrapRef.current.style.opacity = active ? '1' : '0'
      }
      if (progressBarRef.current) {
        progressBarRef.current.style.transform = `scaleX(${progress.toFixed(4)})`
      }
      if (stageTextRef.current) {
        stageTextRef.current.textContent = timeline.stage.label
      }
      if (stageProgressRef?.current) {
        stageProgressRef.current.dataset.progress = progress.toFixed(3)
        stageProgressRef.current.dataset.stage = timeline.stage.id
      }
    },
    [stageProgressRef]
  )

  const handleMetrics = useCallback((metrics) => {
    const el = containerRef.current
    if (el && metrics) {
      el.dataset.archCalls = String(metrics.calls)
      el.dataset.archTriangles = String(metrics.triangles)
      el.dataset.archTextures = String(metrics.textures)
      el.dataset.archDpr = String(metrics.dpr)
      el.dataset.archTier = String(metrics.tier)
      el.dataset.archProgress = Number(metrics.progress || 0).toFixed(3)
      el.dataset.archStage = String(metrics.stage || '')
      el.dataset.archRestoreError = String(metrics.restoreError ?? 0)
      if (metrics.loadMs != null) {
        el.dataset.archLoadMs = String(metrics.loadMs)
      }
      if (metrics.fps != null) {
        el.dataset.archFps = String(metrics.fps)
      }
      if (metrics.avgFps != null) {
        el.dataset.archAvgFps = String(metrics.avgFps)
      }
      if (metrics.minFps != null) {
        el.dataset.archMinFps = String(metrics.minFps)
      }
      if (metrics.avgFrameMs != null) {
        el.dataset.archFrameMs = String(metrics.avgFrameMs)
      }
      if (metrics.p95FrameMs != null) {
        el.dataset.archP95FrameMs = String(metrics.p95FrameMs)
      }
      if (metrics.workMs != null) {
        el.dataset.archWorkMs = String(metrics.workMs)
      }
    }

    if (import.meta.env.DEV && devTelemetryRef.current && metrics) {
      const fpsLabel =
        metrics.avgFps != null
          ? `${metrics.fps}fps (avg ${metrics.avgFps} / min ${metrics.minFps} / p95 ${metrics.p95FrameMs}ms / cpu ${metrics.workMs}ms)`
          : 'demand'
      const loadLabel = metrics.loadMs != null ? `${metrics.loadMs}ms` : '—'
      const progPct = `${Math.round((metrics.progress || 0) * 100)}%`
      devTelemetryRef.current.textContent = `DEV · ${progPct} ${metrics.stage || ''} · ${metrics.calls} calls · ${metrics.triangles} tris · ${metrics.textures} tex · ${metrics.dpr}x · ${loadLabel} · ${fpsLabel} · err=${metrics.restoreError ?? 0}`
    }
  }, [])

  const handleModelReady = useCallback(
    (modelData) => {
      if (typeof onModelReady === 'function') {
        onModelReady(modelData)
      }
    },
    [onModelReady]
  )

  const handleFailure = useCallback(() => {
    webgl.handleRuntimeFailure()
  }, [webgl])

  const showLiveScene = shouldUseWebGL && sceneActivated && hasFirstFrame

  return (
    <div
      ref={containerRef}
      data-arch-mode={showLiveScene ? 'webgl' : 'fallback'}
      className={`relative w-full h-full bg-transparent overflow-hidden select-none ${className}`}
    >
      {/* Real-time full-stage WebGL scene (deferred until after initial paint on desktop, or first interaction/scroll on mobile) */}
      {shouldUseWebGL && sceneActivated && (
        <div
          aria-label="Interactive 3D architectural study of the contemporary KSA villa"
          role="img"
          className={`absolute inset-0 pointer-events-none transition-opacity duration-500 ease-out ${
            showLiveScene ? 'opacity-100' : 'opacity-0'
          }`}
        >
          <ArchitectureErrorBoundary onError={handleFailure} fallback={null}>
            <Suspense fallback={null}>
              <LazyArchitectureScene
                dpr={quality.dpr}
                antialias={quality.antialias}
                simplifiedLighting={quality.simplifiedLighting}
                enableEnvironment={quality.enableEnvironment}
                envResolution={quality.envResolution}
                shouldRender={quality.shouldRender}
                qualityTier={quality.tier}
                scrollStateRef={scrollStateRef}
                invalidateRef={invalidateRef}
                onFirstFrame={handleFirstFrame}
                onFrameUpdate={handleFrameUpdate}
                onMetrics={handleMetrics}
                onModelReady={handleModelReady}
                onContextLost={webgl.handleContextLost}
                onContextRestored={webgl.handleContextRestored}
                onRuntimeError={handleFailure}
              />
            </Suspense>
          </ArchitectureErrorBoundary>
        </div>
      )}

      {/* Architectural annotations & minimal stage progress indicator */}
      {showLiveScene && (
        <>
          <ArchitectureAnnotations overlayRef={annotationsRef} />

          <div
            ref={progressWrapRef}
            aria-hidden="true"
            style={{ opacity: 0 }}
            className="pointer-events-none absolute bottom-0 inset-x-0 z-20 transition-opacity duration-200"
          >
            <div className="ksa-container pb-2.5 flex items-center justify-between gap-4">
              <span
                ref={stageTextRef}
                className="font-display text-[10px] uppercase tracking-[0.22em] text-ksa-ivory/80"
              >
                01 — Assembled Presentation
              </span>
            </div>
            <div className="w-full h-[2px] bg-ksa-border/60 overflow-hidden">
              <div
                ref={progressBarRef}
                style={{ transform: 'scaleX(0)' }}
                className="w-full h-full bg-ksa-orange origin-left"
              />
            </div>
          </div>
        </>
      )}

      {/* Static fallback renders immediately only when slot isn't handled externally */}
      {!shouldUseWebGL && variant === 'standalone' && (
        <div className="absolute inset-0">
          <ArchitectureFallback variant="assembled" />
        </div>
      )}

      {/* Development-only runtime telemetry readout (stripped in production builds) */}
      {import.meta.env.DEV && (
        <div
          ref={devTelemetryRef}
          className="pointer-events-none absolute bottom-3 right-3 z-30 bg-black/80 border border-ksa-border px-2 py-0.5 font-mono text-[10px] text-ksa-muted"
        >
          DEV · initializing WebGL…
        </div>
      )}
    </div>
  )
}
