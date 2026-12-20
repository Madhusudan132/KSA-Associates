export const ASSEMBLY_EXPLOSION_CONFIG = [
  {
    name: 'Landscape_Base',
    index: '08',
    label: 'Landscape Integration',
    detail: 'Crushed basalt gravel, concrete pavers & plantings',
    offsetY: 0.0,
    explodeStart: 0.2,
    explodeEnd: 0.3,
    reassembleStart: 0.9,
    reassembleEnd: 0.96,
  },
  {
    name: 'Foundation',
    index: '07',
    label: 'Foundation',
    detail: 'Honed dark basalt plinth & floating entry steps',
    offsetY: 0.9,
    explodeStart: 0.2,
    explodeEnd: 0.34,
    reassembleStart: 0.85,
    reassembleEnd: 0.96,
  },
  {
    name: 'Ground_Floor_Interior',
    index: '06',
    label: 'Interior Spaces',
    detail: 'Travertine lounge, stacked stone hearth & floating stair',
    offsetY: 1.65,
    explodeStart: 0.22,
    explodeEnd: 0.38,
    reassembleStart: 0.82,
    reassembleEnd: 0.94,
  },
  {
    name: 'Ground_Floor_Glazing',
    index: '05',
    label: 'Glazing System',
    detail: 'Floor-to-ceiling low-iron glass & recessed pivot entry',
    offsetY: 6.75,
    explodeStart: 0.25,
    explodeEnd: 0.41,
    reassembleStart: 0.79,
    reassembleEnd: 0.92,
  },
  {
    name: 'Structural_Frame',
    index: '04',
    label: 'Structural Framework',
    detail: 'Matte charcoal wide-flange steel column & beam grid',
    offsetY: 10.5,
    explodeStart: 0.28,
    explodeEnd: 0.44,
    reassembleStart: 0.77,
    reassembleEnd: 0.9,
  },
  {
    name: 'Floor_Slab',
    index: '03',
    label: 'Floor Slab',
    detail: 'Cantilevered exposed concrete slab with stairwell void',
    offsetY: 12.45,
    explodeStart: 0.31,
    explodeEnd: 0.46,
    reassembleStart: 0.75,
    reassembleEnd: 0.88,
  },
  {
    name: 'Upper_Floor',
    index: '02',
    label: 'Upper Living Spaces',
    detail: 'Master suite, walnut slat cladding & cantilevered balcony',
    offsetY: 13.45,
    explodeStart: 0.34,
    explodeEnd: 0.48,
    reassembleStart: 0.73,
    reassembleEnd: 0.86,
  },
  {
    name: 'Roof_Slab',
    index: '01',
    label: 'Roof System',
    detail: 'Flat exposed concrete overhang & ballast parapet',
    offsetY: 14.65,
    explodeStart: 0.37,
    explodeEnd: 0.5,
    reassembleStart: 0.72,
    reassembleEnd: 0.84,
  },
]

// Top-to-bottom alternating annotation anchors in local assembly coordinates (glTF Y-up)
export const ANNOTATION_ITEMS = [
  {
    index: '01',
    assembly: 'Roof_Slab',
    label: 'Roof System',
    detail: 'Cantilevered concrete overhang & parapet',
    side: 'right',
    localAnchor: [6.2, 7.33, 4.1],
  },
  {
    index: '02',
    assembly: 'Upper_Floor',
    label: 'Upper Living Spaces',
    detail: 'Master suite, walnut slats & balcony',
    side: 'left',
    localAnchor: [-5.1, 5.55, 3.6],
  },
  {
    index: '03',
    assembly: 'Floor_Slab',
    label: 'Floor Slab',
    detail: 'Exposed cantilevered intermediate slab',
    side: 'right',
    localAnchor: [6.2, 3.81, 4.1],
  },
  {
    index: '04',
    assembly: 'Structural_Frame',
    label: 'Structural Framework',
    detail: 'Wide-flange charcoal steel grid',
    side: 'left',
    localAnchor: [-5.95, 2.3, 4.0],
  },
  {
    index: '05',
    assembly: 'Ground_Floor_Glazing',
    label: 'Glazing System',
    detail: 'Low-iron curtain wall & pivot entry',
    side: 'right',
    localAnchor: [5.1, 1.95, 4.05],
  },
  {
    index: '06',
    assembly: 'Ground_Floor_Interior',
    label: 'Interior Spaces',
    detail: 'Living lounge, stone hearth & floating stair',
    side: 'left',
    localAnchor: [-3.1, 1.4, 1.8],
  },
  {
    index: '07',
    assembly: 'Foundation',
    label: 'Foundation',
    detail: 'Honed dark basalt plinth & entry steps',
    side: 'right',
    localAnchor: [5.8, 0.25, 4.8],
  },
  {
    index: '08',
    assembly: 'Landscape_Base',
    label: 'Landscape Integration',
    detail: 'Gravel court, pavers & native plantings',
    side: 'left',
    localAnchor: [-6.8, 0.08, 5.8],
  },
]

export function clamp01(value) {
  if (value <= 0) return 0
  if (value >= 1) return 1
  return value
}

export function easeInOutCubic(t) {
  const x = clamp01(t)
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2
}

export function smoothStepRange(start, end, progress) {
  if (end <= start) return progress >= end ? 1 : 0
  return easeInOutCubic((progress - start) / (end - start))
}

export function getStageInfo(progress) {
  if (progress < 0.2) {
    return { id: 'A', label: '01 — Assembled Presentation' }
  }
  if (progress < 0.5) {
    return { id: 'B', label: '02 — Structural Separation' }
  }
  if (progress < 0.7) {
    return { id: 'C', label: '03 — Architectural Breakdown' }
  }
  return { id: 'D', label: '04 — Reassembly & Transition' }
}

export function evaluateAssemblyFactor(item, progress) {
  if (progress <= 0.2) return 0
  if (progress < 0.5) {
    return smoothStepRange(item.explodeStart, item.explodeEnd, progress)
  }
  if (progress <= 0.72) return 1
  if (progress < 0.96) {
    return 1 - smoothStepRange(item.reassembleStart, item.reassembleEnd, progress)
  }
  return 0
}

export function evaluateTimeline(progress) {
  const p = clamp01(progress)
  const heroFade = smoothStepRange(0.0, 0.16, p)
  const slotToCenterBlend = smoothStepRange(0.0, 0.2, p)

  // Camera explosion pull-back mirrors Stage B (0.20..0.50) and Stage D (0.72..0.96)
  let cameraExplodeBlend = 0
  if (p > 0.2 && p < 0.5) {
    cameraExplodeBlend = smoothStepRange(0.2, 0.5, p)
  } else if (p >= 0.5 && p <= 0.72) {
    cameraExplodeBlend = 1
  } else if (p > 0.72 && p < 0.96) {
    cameraExplodeBlend = 1 - smoothStepRange(0.72, 0.96, p)
  }

  // Annotations fade in at start of Stage C (0.50..0.55) and fade out entering Stage D (0.68..0.73)
  let annotationOpacity = 0
  if (p >= 0.5 && p < 0.55) {
    annotationOpacity = smoothStepRange(0.5, 0.55, p)
  } else if (p >= 0.55 && p <= 0.68) {
    annotationOpacity = 1
  } else if (p > 0.68 && p <= 0.73) {
    annotationOpacity = 1 - smoothStepRange(0.68, 0.73, p)
  }

  return {
    progress: p,
    stage: getStageInfo(p),
    heroFade,
    slotToCenterBlend,
    cameraExplodeBlend,
    annotationOpacity,
  }
}

export function applyExplosionTransforms(assemblies, originalTransforms, progress) {
  if (!assemblies || !originalTransforms) {
    return { maxRestoreError: 0, upperOffsetY: 0, gfOffsetY: 0, moved: false }
  }

  let maxRestoreError = 0
  let upperOffsetY = 0
  let gfOffsetY = 0
  let moved = false

  for (let i = 0; i < ASSEMBLY_EXPLOSION_CONFIG.length; i += 1) {
    const item = ASSEMBLY_EXPLOSION_CONFIG[i]
    const node = assemblies[item.name]
    const orig = originalTransforms[item.name]
    if (!node || !orig) continue

    const factor = evaluateAssemblyFactor(item, progress)
    const offset = item.offsetY * factor
    const targetY = orig.position.y + offset

    if (
      Math.abs(node.position.x - orig.position.x) > 1e-5 ||
      Math.abs(node.position.y - targetY) > 1e-5 ||
      Math.abs(node.position.z - orig.position.z) > 1e-5
    ) {
      moved = true
      node.position.set(orig.position.x, targetY, orig.position.z)
    }
    node.rotation.copy(orig.rotation)
    node.scale.copy(orig.scale)

    if (item.name === 'Upper_Floor') upperOffsetY = offset
    if (item.name === 'Ground_Floor_Interior') gfOffsetY = offset

    if (progress <= 0.001 || progress >= 0.999) {
      const err =
        Math.abs(node.position.x - orig.position.x) +
        Math.abs(node.position.y - orig.position.y) +
        Math.abs(node.position.z - orig.position.z)
      if (err > maxRestoreError) maxRestoreError = err
    }
  }

  return { maxRestoreError, upperOffsetY, gfOffsetY, moved }
}
