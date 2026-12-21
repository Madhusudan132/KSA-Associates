
import * as THREE from 'three'
import { ANNOTATION_ITEMS, clamp01, evaluateTimeline } from './explosionTimeline'

export const VILLA_CAMERA_OFFSET = { x: -21.2, y: 3.65, z: 21.2 }
export const VILLA_CAMERA_TARGET = { x: 0.0, y: 3.65, z: 0.15 }

const ASSEMBLED_HEIGHT = 11.4
const ASSEMBLED_WIDTH = 22.6
const EXPLODED_MODEL_HEIGHT = 26.2
const EXPLODED_WIDTH = 25.4
const EXPLODED_CENTER_Y = 10.65
const BASE_FOV = 22

// Preallocated scratch vectors & projection pool
const _scratchVec = new THREE.Vector3()
const _scratchWorldPos = new THREE.Vector3()

const _projectedPool = ANNOTATION_ITEMS.map((item) => ({
  index: item.index,
  label: item.label,
  detail: item.detail,
  side: item.side,
  ax: 0,
  ay: 0,
}))

function lerp(a, b, t) {
  return a + (b - a) * t
}

export function applyStudioCamera(
  camera,
  width,
  height,
  progress = 0,
  slotRect = null
) {
  const w = Math.max(width, 1)
  const h = Math.max(height, 1)
  const aspect = w / h

  const { slotToCenterBlend, cameraExplodeBlend } =
    evaluateTimeline(progress)

  // Responsive viewport safe region
  const viewportW =
    typeof window !== 'undefined' ? window.innerWidth : w

  const isDesktop = viewportW >= 1024
  const topClearancePx = isDesktop ? 124 : 104
  const bottomClearancePx = isDesktop ? 46 : 168

  const safeHeight = Math.max(
    h - topClearancePx - bottomClearancePx,
    220
  )

  const safeCenterY = topClearancePx + safeHeight * 0.5

  // Assembled and exploded camera distances
  const halfFovRad = THREE.MathUtils.degToRad(BASE_FOV * 0.5)
  const tanHalf = Math.tan(halfFovRad)

  const assembledDistH = ASSEMBLED_HEIGHT / (2 * tanHalf)

  const assembledDistW =
    ASSEMBLED_WIDTH / (2 * tanHalf * Math.max(aspect, 0.42))

  const assembledDist = Math.max(
    assembledDistH,
    assembledDistW
  )

  const explodedFitHeight = EXPLODED_MODEL_HEIGHT * (h / safeHeight)

  const explodedDistH = explodedFitHeight / (2 * tanHalf)

  const explodedDistW =
    EXPLODED_WIDTH / (2 * tanHalf * Math.max(aspect, 0.42))

  const explodedDist = Math.max(
    explodedDistH,
    explodedDistW
  )

  // Initial hero camera framing
  let slotFov = BASE_FOV

  let slotDist = Math.hypot(
    VILLA_CAMERA_OFFSET.x,
    VILLA_CAMERA_OFFSET.z
  )

  let slotOffsetY = 0

  if (slotRect && slotRect.height > 20 && h > 100) {
    const slotAspect = slotRect.width / slotRect.height

    const slotDistMultiplier =
      slotAspect < 1.85
        ? Math.max(1, 1.88 / Math.max(slotAspect, 0.9))
        : 1

    slotDist =
      Math.hypot(
        VILLA_CAMERA_OFFSET.x,
        VILLA_CAMERA_OFFSET.z
      ) * slotDistMultiplier

    const tanSlot = tanHalf * (h / slotRect.height)

    slotFov = THREE.MathUtils.radToDeg(
      2 * Math.atan(tanSlot)
    )

    const slotCenterY =
      slotRect.top + slotRect.height * 0.5

    slotOffsetY = h * 0.5 - slotCenterY
  }

  // Smooth camera transitions
  const stageACenteredDist = lerp(
    slotDist,
    assembledDist,
    slotToCenterBlend
  )

  const dist = lerp(
    stageACenteredDist,
    explodedDist,
    cameraExplodeBlend
  )

  const fov = lerp(
    slotFov,
    BASE_FOV,
    slotToCenterBlend
  )

  const stageAOffsetY = lerp(
    slotOffsetY,
    0,
    slotToCenterBlend
  )

  const explodedOffsetY = h * 0.5 - safeCenterY

  const viewOffsetY = lerp(
    stageAOffsetY,
    explodedOffsetY,
    cameraExplodeBlend
  )

  const centerY = lerp(
    VILLA_CAMERA_TARGET.y,
    EXPLODED_CENTER_Y,
    cameraExplodeBlend
  )

  const diag = dist * Math.SQRT1_2

  const prevViewY = camera.view?.enabled
    ? camera.view.offsetY
    : 0

  const projectionDirty =
    Math.abs(camera.fov - fov) > 1e-4 ||
    Math.abs(camera.aspect - aspect) > 1e-4 ||
    Math.abs(prevViewY - viewOffsetY) > 0.15

  camera.position.set(-diag, centerY, diag)

  camera.lookAt(
    VILLA_CAMERA_TARGET.x,
    centerY,
    VILLA_CAMERA_TARGET.z
  )

  if (projectionDirty) {
    camera.fov = fov
    camera.near = 0.5
    camera.far = 320
    camera.aspect = aspect

    if (Math.abs(viewOffsetY) > 0.25) {
      camera.setViewOffset(
        w,
        h,
        0,
        viewOffsetY,
        w,
        h
      )
    } else {
      camera.clearViewOffset()
    }

    camera.updateProjectionMatrix()
  }
}

// Architectural annotation projection
export function projectAnnotations(
  camera,
  width,
  height,
  assemblies
) {
  if (!camera || !assemblies || width <= 0 || height <= 0) {
    return _projectedPool
  }

  for (let i = 0; i < ANNOTATION_ITEMS.length; i += 1) {
    const item = ANNOTATION_ITEMS[i]
    const out = _projectedPool[i]
    const node = assemblies[item.assembly]

    if (!node) continue

    node.getWorldPosition(_scratchWorldPos)

    _scratchVec.set(
      _scratchWorldPos.x + item.localAnchor[0],
      _scratchWorldPos.y + item.localAnchor[1],
      _scratchWorldPos.z + item.localAnchor[2]
    )

    _scratchVec.project(camera)

    const ax = (_scratchVec.x * 0.5 + 0.5) * width
    const ay = (-_scratchVec.y * 0.5 + 0.5) * height

    out.ax = clamp01(ax / width) * width
    out.ay = clamp01(ay / height) * height
  }

  return _projectedPool
}

// Shadow map optimization
export function configureShadowMapUpdate(
  gl,
  autoUpdate,
  needsUpdate = false
) {
  if (!gl?.shadowMap) return

  gl.shadowMap.autoUpdate = autoUpdate

  if (needsUpdate) {
    gl.shadowMap.needsUpdate = true
  }
}

// Studio environment management
export function applyStudioEnvironment(
  scene,
  texture,
  intensity
) {
  const previousEnv = scene.environment
  const previousIntensity = scene.environmentIntensity

  scene.environment = texture
  scene.environmentIntensity = intensity

  return () => {
    scene.environment = previousEnv
    scene.environmentIntensity = previousIntensity
  }
}

// ==========================================
// ARCHITECTURAL MATERIAL TUNING
// Neutral concrete, natural timber,
// soft interior lighting and charcoal steel
// ==========================================

const MATERIAL_TUNING = {
  Mat_Architectural_Glass: (mat) => {
    mat.color.setRGB(0.12, 0.17, 0.21)
    mat.opacity = 0.15
    mat.transparent = true
    mat.depthWrite = false
    mat.roughness = 0.04
    mat.metalness = 0.06
    mat.envMapIntensity = 1.05
    mat.side = THREE.FrontSide
  },

  Mat_Sheer_Curtain: (mat) => {
    mat.color.setRGB(0.56, 0.52, 0.47)
    mat.opacity = 0.66
    mat.transparent = true
    mat.depthWrite = false
    mat.roughness = 0.88
    mat.envMapIntensity = 0.18
  },

  Mat_Interior_Plaster: (mat) => {
    mat.color.setRGB(0.38, 0.35, 0.31)
    mat.roughness = 0.9
    mat.envMapIntensity = 0.14
  },

  Mat_Fabric_Neutral: (mat) => {
    mat.color.setRGB(0.58, 0.54, 0.47)
    mat.roughness = 0.9
    mat.envMapIntensity = 0.14
  },

  Mat_Fabric_Charcoal: (mat) => {
    mat.color.setRGB(0.08, 0.075, 0.072)
    mat.roughness = 0.88
    mat.envMapIntensity = 0.14
  },

  Mat_Fabric_Accent: (mat) => {
    mat.color.setRGB(0.34, 0.19, 0.11)
    mat.roughness = 0.86
    mat.envMapIntensity = 0.16
  },

  Mat_Interior_Travertine: (mat) => {
    mat.color.setRGB(0.38, 0.34, 0.29)
    mat.roughness = 0.44
    mat.envMapIntensity = 0.28
  },

  Mat_Interior_Oak: (mat) => {
    mat.color.setRGB(0.24, 0.135, 0.072)
    mat.roughness = 0.46
    mat.envMapIntensity = 0.28
  },

  // Natural walnut timber
  Mat_Warm_Timber: (mat) => {
    mat.color.setRGB(1.0, 0.98, 0.92)
    mat.roughness = 0.56
    mat.envMapIntensity = 0.65
  },

  // Brighter neutral exposed concrete
Mat_Exposed_Concrete: (mat) => {
  mat.color.setRGB(0.98, 0.98, 0.96)
  mat.roughness = 0.82
  mat.envMapIntensity = 0.65
},

  Mat_Dark_Basalt: (mat) => {
    mat.color.setRGB(0.86, 0.88, 0.92)
    mat.roughness = 0.58
    mat.envMapIntensity = 0.38
  },

  Mat_Hearth_Stone: (mat) => {
    mat.color.setRGB(0.84, 0.8, 0.74)
    mat.roughness = 0.84
    mat.envMapIntensity = 0.2
  },

  // Visible charcoal steel
Mat_Dark_Metal: (mat) => {
  mat.color.setRGB(0.035, 0.040, 0.045)
  mat.metalness = 0.66
  mat.roughness = 0.42
  mat.envMapIntensity = 0.75
},

  Mat_Bronze_Accent: (mat) => {
    mat.color.setRGB(0.42, 0.28, 0.16)
    mat.metalness = 0.82
    mat.roughness = 0.32
    mat.envMapIntensity = 0.85
  },

  // Natural landscape illumination
  Mat_Landscape_Grass: (mat) => {
    mat.roughness = 0.86
    mat.envMapIntensity = 0.65
  },

  Mat_Landscape_Gravel: (mat) => {
    mat.roughness = 0.92
    mat.envMapIntensity = 0.18
  },

  Mat_Foliage_Shrub: (mat) => {
    mat.color.setRGB(0.028, 0.062, 0.024)
    mat.roughness = 0.8
    mat.envMapIntensity = 0.16
  },

  Mat_Foliage_Grass: (mat) => {
    mat.color.setRGB(0.052, 0.092, 0.034)
    mat.roughness = 0.76
    mat.envMapIntensity = 0.18
  },

  // Soft warm-white architectural LEDs
Mat_Warm_LED: (mat) => {
  mat.emissive.set('#FFB057')
  mat.emissiveIntensity = 1.85
},
  Mat_Hearth_Glow: (mat) => {
    mat.emissive.set('#FF6618')
    mat.emissiveIntensity = 2.4
  },
}

const NON_SHADOW_MATS = new Set([
  'Mat_Architectural_Glass',
  'Mat_Sheer_Curtain',
  'Mat_Warm_LED',
  'Mat_Hearth_Glow',
])

// Material cloning and mesh optimization
export function tuneVillaMaterialsAndMeshes(clonedScene) {
  const cloneCache = new Map()
  const clonedMaterials = []

  clonedScene.traverse((obj) => {
    if (!obj.isMesh) return

    const wasArray = Array.isArray(obj.material)

    const sourceMats = wasArray
      ? obj.material
      : [obj.material]

    let castsShadow = true

    const nextMats = sourceMats.map((mat) => {
      if (!mat) return mat

      let tuned = cloneCache.get(mat)

      if (!tuned) {
        tuned = mat.clone()

        const tuner = MATERIAL_TUNING[mat.name]

        if (tuner) {
          tuner(tuned)
        }

        tuned.needsUpdate = true

        cloneCache.set(mat, tuned)
        clonedMaterials.push(tuned)
      }

      if (mat.name === 'Mat_Architectural_Glass') {
        obj.renderOrder = 2
      } else if (mat.name === 'Mat_Sheer_Curtain') {
        obj.renderOrder = 1
      }

      if (NON_SHADOW_MATS.has(mat.name)) {
        castsShadow = false
      }

      return tuned
    })

    obj.material = wasArray ? nextMats : nextMats[0]

    obj.castShadow = castsShadow
    obj.receiveShadow = castsShadow
  })

  return clonedMaterials
}

// Architecture performance metrics
export function recordArchitectureMetrics(
  gl,
  scene,
  dpr,
  qualityTier,
  extras = {}
) {
  if (typeof window === 'undefined') return null

  const metrics = {
    calls: gl.info.render.calls,
    triangles: gl.info.render.triangles,
    geometries: gl.info.memory.geometries,
    textures: gl.info.memory.textures,
    dpr,
    tier: qualityTier,

    loadMs: window.__KSA_ARCH_LOAD_MS__ ?? null,

    fps: extras.fps ?? null,
    avgFps: extras.avgFps ?? null,
    minFps: extras.minFps ?? null,

    avgFrameMs: extras.avgFrameMs ?? null,
    p95FrameMs: extras.p95FrameMs ?? null,
    workMs: extras.workMs ?? null,

    progress: extras.progress ?? 0,

    stage:
      extras.stage ?? '01 — Assembled Presentation',

    restoreError: extras.restoreError ?? 0,

    hasVillaRoot: Boolean(
      extras.hasVillaRoot ??
      scene.getObjectByName('KSA_Villa')
    ),
  }

  window.__KSA_ARCH_METRICS__ = metrics

  return metrics
}
