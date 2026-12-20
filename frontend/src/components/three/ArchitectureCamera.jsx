import { useEffect } from 'react'
import { useThree } from '@react-three/fiber'
import { applyStudioCamera } from '../../lib/threeHelpers'

export default function ArchitectureCamera({ scrollStateRef = null }) {
  const { camera, size, invalidate } = useThree()

  useEffect(() => {
    const state = scrollStateRef?.current || { progress: 0, slotRect: null }
    applyStudioCamera(camera, size.width, size.height, state.progress || 0, state.slotRect || null)
    invalidate()
  }, [camera, invalidate, scrollStateRef, size.height, size.width])

  return null
}
