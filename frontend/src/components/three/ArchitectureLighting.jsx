import { useEffect, useMemo, useRef } from 'react'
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

  const pmremGenerator = useMemo(() => new THREE.PMREMGenerator(gl), [gl])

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

  useEffect(() => {
    if (!enableEnvironment) return undefined

    pmremGenerator.compileEquirectangularShader()
    const roomEnv = new RoomEnvironment()
    const renderTarget = pmremGenerator.fromScene(roomEnv, 0.04, 0.1, 100)
    const restoreEnv = applyStudioEnvironment(
      scene,
      renderTarget.texture,
      simplified ? 0.14 : 0.18
    )
    invalidate()

    return () => {
      restoreEnv()
      renderTarget.dispose()
      roomEnv.dispose()
    }
  }, [enableEnvironment, envResolution, gl, invalidate, pmremGenerator, scene, simplified])

  useEffect(() => {
    return () => {
      pmremGenerator.dispose()
    }
  }, [pmremGenerator])

  return (
    <>
      <ambientLight intensity={0.06} color="#A8B6CC" />
      <hemisphereLight args={['#98AECB', '#141210', 0.14]} />

      {/* Directional architectural key light with expanded frustum covering exploded layers */}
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

      {/* Cool rear-right rim light defining concrete roof coping & charcoal steel against #000000 */}
      <directionalLight position={[9, 16, -16]} intensity={2.25} color="#CCE0FF" />

      {/* Restrained cool shadow-side fill */}
      <directionalLight position={[16, 7, 12]} intensity={0.32} color="#86A0C8" />

      {/* Warm 2750K-2900K interior pools following exploding assemblies */}
      <pointLight
        ref={gfLivingRef}
        position={[-3.0, 2.75, 1.5]}
        intensity={5.8}
        distance={8.5}
        decay={1.8}
        color="#FFA846"
      />
      <pointLight
        ref={ufMasterRef}
        position={[-2.8, 6.25, 1.4]}
        intensity={5.8}
        distance={8.5}
        decay={1.8}
        color="#FFA846"
      />
      {!simplified && (
        <>
          <pointLight
            ref={gfKitchenRef}
            position={[3.6, 2.75, -0.3]}
            intensity={4.6}
            distance={7.5}
            decay={1.8}
            color="#FFAE50"
          />
          <pointLight
            ref={gfHearthRef}
            position={[0.35, 1.05, 1.05]}
            intensity={2.4}
            distance={4.5}
            decay={1.8}
            color="#FF6416"
          />
          <pointLight
            ref={ufTimberRef}
            position={[0.9, 4.4, 4.3]}
            intensity={2.2}
            distance={4.2}
            decay={1.8}
            color="#FF9E3D"
          />
        </>
      )}
    </>
  )
}
