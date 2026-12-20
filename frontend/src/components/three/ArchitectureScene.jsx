import { Suspense, useCallback, useEffect, useRef } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { applyExplosionTransforms, evaluateTimeline } from '../../lib/explosionTimeline'
import {
  applyStudioCamera,
  configureShadowMapUpdate,
  projectAnnotations,
  recordArchitectureMetrics,
} from '../../lib/threeHelpers'
import ArchitectureCamera from './ArchitectureCamera'
import ArchitectureLighting from './ArchitectureLighting'
import VillaModel from './VillaModel'

function syncInteriorLightHeights(lights, upperOffsetY, gfOffsetY) {
  if (!lights) return
  if (lights.gfLiving) lights.gfLiving.position.y = 2.75 + gfOffsetY
  if (lights.gfKitchen) lights.gfKitchen.position.y = 2.75 + gfOffsetY
  if (lights.gfHearth) lights.gfHearth.position.y = 1.05 + gfOffsetY
  if (lights.ufMaster) lights.ufMaster.position.y = 6.25 + upperOffsetY
  if (lights.ufTimber) lights.ufTimber.position.y = 4.4 + upperOffsetY
}

function ChoreographyDriver({
  scrollStateRef,
  modelDataRef,
  lightRefs,
  invalidateRef,
  shadowsEnabled,
  onFirstFrame,
  onFrameUpdate,
  onMetrics,
  qualityTier,
  dpr,
}) {
  const { gl, scene, camera, size, invalidate } = useThree()
  const firstFrameFiredRef = useRef(false)
  const compiledRef = useRef(false)
  const pendingRafRef = useRef(0)
  const lastProgressRef = useRef(-1)
  const lastSizeRef = useRef({ w: 0, h: 0 })
  const lastMetricsPushRef = useRef(0)
  const shadowRefreshFramesRef = useRef(2)
  const fpsTrackerRef = useRef({
    lastActiveTime: 0,
    wasActivePrevFrame: false,
    frameMsSamples: [],
    workMsSamples: [],
    currentFps: null,
    avgFps: null,
    minFps: null,
    avgFrameMs: null,
    p95FrameMs: null,
    avgWorkMs: null,
  })

  useEffect(() => {
    if (shadowsEnabled) {
      configureShadowMapUpdate(gl, false, true)
      shadowRefreshFramesRef.current = 2
    } else {
      configureShadowMapUpdate(gl, false, false)
    }
  }, [gl, shadowsEnabled])

  useEffect(() => {
    invalidate()
  }, [invalidate, size.width, size.height])

  useEffect(() => {
    if (invalidateRef) {
      invalidateRef.current = invalidate
    }
    return () => {
      cancelAnimationFrame(pendingRafRef.current)
      if (invalidateRef) {
        invalidateRef.current = null
      }
    }
  }, [invalidate, invalidateRef])

  useFrame(() => {
    const modelData = modelDataRef.current
    if (!modelData?.root) return

    if (!compiledRef.current) {
      gl.compile(scene, camera)
      compiledRef.current = true
    }

    const workStart = typeof performance !== 'undefined' ? performance.now() : 0
    const scrollState = scrollStateRef?.current || { progress: 0, slotRect: null }
    const progress = scrollState.progress ?? 0
    const slotRect = scrollState.slotRect ?? null
    const sizeChanged =
      lastSizeRef.current.w !== size.width || lastSizeRef.current.h !== size.height
    const progressDelta = Math.abs(progress - lastProgressRef.current)
    const progressChanged = progressDelta > 1e-5

    // Apply exact non-accumulating transforms relative to immutable originalTransforms
    const { maxRestoreError, upperOffsetY, gfOffsetY, moved } = applyExplosionTransforms(
      modelData.assemblies,
      modelData.originalTransforms,
      progress
    )

    if (moved) {
      syncInteriorLightHeights(lightRefs.current, upperOffsetY, gfOffsetY)
    }

    // Update two-point architectural camera smoothly across Stages A-D
    applyStudioCamera(camera, size.width, size.height, progress, slotRect)

    // Render dynamic shadow map only on initial settle or when layers are moving
    if (shadowsEnabled && (moved || shadowRefreshFramesRef.current > 0)) {
      configureShadowMapUpdate(gl, false, true)
      if (shadowRefreshFramesRef.current > 0) {
        shadowRefreshFramesRef.current -= 1
      }
    }

    // Evaluate stage & project architectural annotations only when active
    const timeline = evaluateTimeline(progress)
    const layoutDirty = moved || sizeChanged || progressChanged
    const projected =
      timeline.annotationOpacity > 0.005
        ? projectAnnotations(camera, size.width, size.height, modelData.assemblies)
        : null

    if (typeof onFrameUpdate === 'function') {
      onFrameUpdate({
        progress,
        timeline,
        projected,
        width: size.width,
        height: size.height,
        restoreError: maxRestoreError,
        layoutDirty,
      })
    }

    const workEnd = typeof performance !== 'undefined' ? performance.now() : 0
    const workMs = workEnd - workStart

    // Measure consecutive active scroll frames cleanly (ignoring demand-idle pauses)
    const tracker = fpsTrackerRef.current
    if (typeof performance !== 'undefined') {
      const activeScroll = progressDelta > 0.0002
      if (activeScroll) {
        const dt = workEnd - tracker.lastActiveTime
        if (tracker.wasActivePrevFrame && dt > 2 && dt < 160) {
          tracker.frameMsSamples.push(dt)
          if (tracker.frameMsSamples.length > 90) tracker.frameMsSamples.shift()

          tracker.workMsSamples.push(workMs)
          if (tracker.workMsSamples.length > 90) tracker.workMsSamples.shift()

          const instFps = Math.min(120, Math.round(1000 / dt))
          tracker.currentFps = instFps

          const count = tracker.frameMsSamples.length
          let sumDt = 0
          let maxDt = 0
          for (let i = 0; i < count; i += 1) {
            const v = tracker.frameMsSamples[i]
            sumDt += v
            if (v > maxDt) maxDt = v
          }
          const avgDt = sumDt / count
          tracker.avgFrameMs = Number(avgDt.toFixed(2))
          tracker.avgFps = Math.min(120, Math.round(1000 / Math.max(avgDt, 1)))
          tracker.minFps = Math.min(120, Math.round(1000 / Math.max(maxDt, 1)))

          const sorted = tracker.frameMsSamples.slice().sort((a, b) => a - b)
          const p95Idx = Math.min(count - 1, Math.floor(count * 0.95))
          tracker.p95FrameMs = Number(sorted[p95Idx].toFixed(2))

          let sumWork = 0
          for (let i = 0; i < tracker.workMsSamples.length; i += 1) {
            sumWork += tracker.workMsSamples[i]
          }
          tracker.avgWorkMs = Number((sumWork / tracker.workMsSamples.length).toFixed(2))
        }
        tracker.lastActiveTime = workEnd
        tracker.wasActivePrevFrame = true
      } else {
        tracker.wasActivePrevFrame = false
      }
    }

    lastProgressRef.current = progress
    lastSizeRef.current.w = size.width
    lastSizeRef.current.h = size.height

    const nowMs = typeof performance !== 'undefined' ? performance.now() : 0
    const settled = !progressChanged || progress <= 0.001 || progress >= 0.999
    if (settled || nowMs - lastMetricsPushRef.current > 90) {
      lastMetricsPushRef.current = nowMs
      cancelAnimationFrame(pendingRafRef.current)
      pendingRafRef.current = requestAnimationFrame(() => {
        const metrics = recordArchitectureMetrics(gl, scene, dpr, qualityTier, {
          fps: tracker.currentFps,
          avgFps: tracker.avgFps,
          minFps: tracker.minFps,
          avgFrameMs: tracker.avgFrameMs,
          p95FrameMs: tracker.p95FrameMs,
          workMs: tracker.avgWorkMs,
          progress,
          stage: timeline.stage.label,
          restoreError: maxRestoreError,
          hasVillaRoot: Boolean(modelData.root),
        })
        if (metrics && typeof onMetrics === 'function') {
          onMetrics(metrics)
        }
      })
    }

    if (!firstFrameFiredRef.current) {
      firstFrameFiredRef.current = true
      if (typeof onFirstFrame === 'function') {
        onFirstFrame()
      }
    }
  })

  return null
}

export default function ArchitectureScene({
  dpr = 1.5,
  antialias = true,
  simplifiedLighting = false,
  enableEnvironment = true,
  envResolution = 256,
  shouldRender = true,
  qualityTier = 'high',
  scrollStateRef = null,
  invalidateRef = null,
  onFirstFrame,
  onFrameUpdate,
  onMetrics,
  onModelReady,
  onContextLost,
  onContextRestored,
  onRuntimeError,
}) {
  const modelDataRef = useRef(null)
  const lightRefs = useRef({})
  const cleanupListenersRef = useRef(null)

  const handleModelReady = useCallback(
    (modelData) => {
      modelDataRef.current = modelData
      if (typeof onModelReady === 'function') {
        onModelReady(modelData)
      }
    },
    [onModelReady]
  )

  const handleLightsReady = useCallback((lightsMap) => {
    lightRefs.current = lightsMap
  }, [])

  useEffect(() => {
    return () => {
      if (cleanupListenersRef.current) {
        cleanupListenersRef.current()
        cleanupListenersRef.current = null
      }
    }
  }, [])

  const handleCreated = useCallback(
    ({ gl }) => {
      const canvas = gl.domElement

      const handleLost = (event) => {
        event.preventDefault()
        if (typeof onContextLost === 'function') {
          onContextLost()
        }
      }

      const handleRestored = () => {
        if (typeof onContextRestored === 'function') {
          onContextRestored()
        }
      }

      canvas.addEventListener('webglcontextlost', handleLost, false)
      canvas.addEventListener('webglcontextrestored', handleRestored, false)

      if (typeof gl.setClearColor === 'function') {
        gl.setClearColor(0x000000, 0)
      }

      cleanupListenersRef.current = () => {
        canvas.removeEventListener('webglcontextlost', handleLost, false)
        canvas.removeEventListener('webglcontextrestored', handleRestored, false)
      }
    },
    [onContextLost, onContextRestored]
  )

  const handlePointerError = useCallback(
    (err) => {
      if (typeof onRuntimeError === 'function') {
        onRuntimeError(err)
      }
    },
    [onRuntimeError]
  )

  return (
    <Canvas
      dpr={dpr}
      shadows={!simplifiedLighting}
      frameloop={shouldRender ? 'demand' : 'never'}
      gl={{
        antialias,
        alpha: true,
        powerPreference: 'high-performance',
        toneMapping: THREE.ACESFilmicToneMapping,
        toneMappingExposure: 0.94,
      }}
      onCreated={handleCreated}
      onError={handlePointerError}
      className="w-full h-full block bg-transparent pointer-events-none"
      style={{ background: 'transparent', pointerEvents: 'none' }}
    >
      <ArchitectureCamera scrollStateRef={scrollStateRef} />
      <ArchitectureLighting
        simplified={simplifiedLighting}
        enableEnvironment={enableEnvironment}
        envResolution={envResolution}
        onLightsReady={handleLightsReady}
      />
      <Suspense fallback={null}>
        <VillaModel onModelReady={handleModelReady} />
      </Suspense>
      <ChoreographyDriver
        scrollStateRef={scrollStateRef}
        modelDataRef={modelDataRef}
        lightRefs={lightRefs}
        invalidateRef={invalidateRef}
        shadowsEnabled={!simplifiedLighting}
        onFirstFrame={onFirstFrame}
        onFrameUpdate={onFrameUpdate}
        onMetrics={onMetrics}
        qualityTier={qualityTier}
        dpr={dpr}
      />
    </Canvas>
  )
}
