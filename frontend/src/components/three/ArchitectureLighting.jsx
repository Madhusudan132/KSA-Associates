
import { useEffect, useRef } from 'react'
import { useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { applyStudioEnvironment } from '../../lib/threeHelpers'

export default function ArchitectureLighting({
  simplified = false,
  enableEnvironment = true,
  envResolution = 256,
  onLightsReady = null,
}) {
  const { gl, scene, invalidate } = useThree()

  const gfLivingRef = useRef(null)
  const ufMasterRef = useRef(null)
  const gfKitchenRef = useRef(null)
  const gfHearthRef = useRef(null)
  const ufTimberRef = useRef(null)

  // Register interior lights for scroll choreography.
  useEffect(() => {
    if (typeof onLightsReady === 'function') {
      onLightsReady({
        gfLiving: gfLivingRef.current,
        ufMaster: ufMasterRef.current,
        gfKitchen: gfKitchenRef.current,
        gfHearth: gfHearthRef.current,
        ufTimber: ufTimberRef.current,
      })
    }
  }, [onLightsReady, simplified])

  // Studio environment with a single resource lifecycle.
  // Compatible with React StrictMode effect replay.
  useEffect(() => {
    if (!enableEnvironment) return undefined

    const pmremGenerator = new THREE.PMREMGenerator(gl)
    const roomEnv = new RoomEnvironment()

    pmremGenerator.compileEquirectangularShader()

    const renderTarget = pmremGenerator.fromScene(
      roomEnv,
      0.04,
      0.1,
      100
    )

    const restoreEnv = applyStudioEnvironment(
      scene,
      renderTarget.texture,
      simplified ? 0.30 : 0.45
    )

    invalidate()

    return () => {
      restoreEnv()
      renderTarget.dispose()
      roomEnv.dispose()
      pmremGenerator.dispose()
    }
  }, [
    enableEnvironment,
    envResolution,
    gl,
    invalidate,
    scene,
    simplified,
  ])

  return (
    <>
      {/* ==========================================
          GLOBAL STUDIO ILLUMINATION
          ========================================== */}

      {/* Soft neutral ambient illumination */}
      <ambientLight
        intensity={0.30}
        color="#E3E9F2"
      />

      {/* Natural sky illumination and ground bounce */}
      <hemisphereLight
        args={['#C8D9F0', '#756B5D', 0.45]}
      />

      {/* ==========================================
          EXTERIOR ARCHITECTURAL LIGHTING
          ========================================== */}

      {/* Main architectural key light */}
      <directionalLight
        position={[-16, 18, 13]}
        intensity={2.5}
        color="#FFF4E4"
        castShadow={!simplified}
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        shadow-camera-left={-15}
        shadow-camera-right={15}
        shadow-camera-top={26}
        shadow-camera-bottom={-6}
        shadow-camera-near={6}
        shadow-camera-far={65}
        shadow-bias={-0.0004}
        shadow-normalBias={0.025}
      />

      {/* Cool rear rim light for structural definition */}
      <directionalLight
        position={[9, 16, -16]}
        intensity={2.25}
        color="#CCE0FF"
      />

      {/* Neutral side fill for exterior visibility */}
      <directionalLight
        position={[16, 7, 12]}
        intensity={0.95}
        color="#F0F4FF"
      />

      {/* Roof and floor slab underside illumination */}
      <directionalLight
        position={[0, -8, 12]}
        intensity={1.15}
        color="#FFFFFF"
      />

      {/* Soft architectural underside illumination */}
<directionalLight
  position={[0, -8, 12]}
  intensity={1.15}
  color="#F5F1E8"
/>

      {/* ==========================================
          WARM INTERIOR ARCHITECTURAL LIGHTING
          ========================================== */}

      {/* Ground-floor living room */}
      <pointLight
        ref={gfLivingRef}
        position={[-3.0, 2.75, 1.5]}
        intensity={5.8}
        distance={8.5}
        decay={1.8}
        color="#FFE4C2"
      />

      {/* Upper-floor master bedroom */}
      <pointLight
        ref={ufMasterRef}
        position={[-2.8, 6.25, 1.4]}
        intensity={5.8}
        distance={8.5}
        decay={1.8}
        color="#FFE4C2"
      />

      {/* Additional interior lights for full-quality mode */}
      {!simplified && (
        <>
          {/* Kitchen lighting */}
          <pointLight
            ref={gfKitchenRef}
            position={[3.6, 2.75, -0.3]}
            intensity={4.6}
            distance={7.5}
            decay={1.8}
            color="#FFF0D8"
          />

          {/* Warm hearth lighting */}
          <pointLight
            ref={gfHearthRef}
            position={[0.35, 1.05, 1.05]}
            intensity={2.4}
            distance={4.5}
            decay={1.8}
            color="#FFAA66"
          />

          {/* Subtle walnut timber accent lighting */}
          <pointLight
            ref={ufTimberRef}
            position={[0.9, 4.4, 4.3]}
            intensity={2.2}
            distance={4.2}
            decay={1.8}
            color="#FFD6A3"
          />
        </>
      )}
    </>
  )
}
