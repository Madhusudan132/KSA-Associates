import { useEffect, useMemo } from 'react'
import { useGLTF } from '@react-three/drei'
import { tuneVillaMaterialsAndMeshes } from '../lib/threeHelpers'

export const KSA_MODEL_PATH = '/models/ksa-villa.glb'
export const KSA_DRACO_PATH = '/draco/'

export const KSA_TOP_ASSEMBLIES = [
  'Roof_Slab',
  'Upper_Floor',
  'Floor_Slab',
  'Structural_Frame',
  'Ground_Floor_Glazing',
  'Ground_Floor_Interior',
  'Foundation',
  'Landscape_Base',
]

export const KSA_NESTED_ASSEMBLIES = {
  Upper_Floor: ['Timber_Cladding', 'Upper_Walls', 'Upper_Glazing', 'Upper_Interior', 'Balcony'],
  Structural_Frame: ['Columns', 'Beams'],
}

// Configure self-hosted Draco decoder path once at module load (no external CDN)
useGLTF.setDecoderPath(KSA_DRACO_PATH)

function captureOriginalTransform(object) {
  return {
    position: object.position.clone(),
    rotation: object.rotation.clone(),
    scale: object.scale.clone(),
  }
}

export function useArchitectureModel() {
  const gltf = useGLTF(KSA_MODEL_PATH, KSA_DRACO_PATH, false)

  // Clone scene graph and runtime materials without mutating Drei's shared cached GLTF scene.
  // Underlying BufferGeometries and Textures remain shared across mounts.
  const prepared = useMemo(() => {
    const clonedScene = gltf.scene.clone(true)
    const root = clonedScene.getObjectByName('KSA_Villa') || clonedScene

    const assemblies = {}
    const originalTransforms = {}
    const nestedAssemblies = {}

    for (const name of KSA_TOP_ASSEMBLIES) {
      const node = root.getObjectByName(name)
      if (node) {
        assemblies[name] = node
        originalTransforms[name] = captureOriginalTransform(node)
      }
    }

    for (const [parentName, children] of Object.entries(KSA_NESTED_ASSEMBLIES)) {
      const parentNode = assemblies[parentName]
      if (!parentNode) continue
      nestedAssemblies[parentName] = {}
      for (const childName of children) {
        const sub = parentNode.getObjectByName(childName)
        if (sub) {
          nestedAssemblies[parentName][childName] = sub
          originalTransforms[`${parentName}.${childName}`] = captureOriginalTransform(sub)
        }
      }
    }

    const clonedMaterials = tuneVillaMaterialsAndMeshes(clonedScene)

    return {
      scene: clonedScene,
      root,
      assemblies,
      nestedAssemblies,
      originalTransforms,
      clonedMaterials,
    }
  }, [gltf.scene])

  useEffect(() => {
    if (typeof window !== 'undefined' && typeof performance !== 'undefined') {
      const start = window.__KSA_ARCH_MOUNT_MS__ ?? 0
      window.__KSA_ARCH_LOAD_MS__ = Math.max(0, Math.round(performance.now() - start))
    }

    return () => {
      // Dispose only cloned runtime material instances (never shared textures or geometries)
      for (const mat of prepared.clonedMaterials) {
        mat.dispose()
      }
    }
  }, [prepared])

  return prepared
}
