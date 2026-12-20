import { useEffect } from 'react'
import { useThree } from '@react-three/fiber'
import { useArchitectureModel } from '../../hooks/useArchitectureModel'

export default function VillaModel({ onModelReady }) {
  const modelData = useArchitectureModel()
  const { invalidate } = useThree()

  useEffect(() => {
    if (typeof onModelReady === 'function') {
      onModelReady(modelData)
    }
    invalidate()
  }, [modelData, onModelReady, invalidate])

  return <primitive object={modelData.scene} />
}
