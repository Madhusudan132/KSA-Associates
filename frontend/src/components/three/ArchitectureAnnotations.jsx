import { useCallback, useImperativeHandle, useRef } from 'react'
import { ANNOTATION_ITEMS } from '../../lib/explosionTimeline'

function resolveNonOverlappingY(items, minY, maxY, minGap) {
  if (items.length === 0) return
  items.sort((a, b) => a.targetY - b.targetY)
  items[0].y = Math.max(minY, Math.min(maxY, items[0].targetY))
  for (let i = 1; i < items.length; i += 1) {
    items[i].y = Math.max(items[i].targetY, items[i - 1].y + minGap)
  }
  const overflow = items[items.length - 1].y - maxY
  if (overflow > 0) {
    items[items.length - 1].y = maxY
    for (let i = items.length - 2; i >= 0; i -= 1) {
      items[i].y = Math.min(items[i].y, items[i + 1].y - minGap)
    }
  }
}

export default function ArchitectureAnnotations({ overlayRef }) {
  const rootRef = useRef(null)
  const labelRefs = useRef({})
  const lineRefs = useRef({})
  const dotRefs = useRef({})
  const mobileBadgeRefs = useRef({})
  const leftPoolRef = useRef(
    ANNOTATION_ITEMS.filter((item) => item.side === 'left').map((item) => ({ ...item, targetY: 0, y: 0 }))
  )
  const rightPoolRef = useRef(
    ANNOTATION_ITEMS.filter((item) => item.side !== 'left').map((item) => ({ ...item, targetY: 0, y: 0 }))
  )
  const lastLayoutKeyRef = useRef('')

  const update = useCallback(({ projected, opacity, width, height, stageLabel, progress, layoutDirty = true }) => {
    const root = rootRef.current
    if (!root) return

    root.style.opacity = String(opacity)
    root.dataset.annotationsOpacity = opacity.toFixed(2)
    root.dataset.stageLabel = stageLabel || ''
    root.dataset.progress = progress.toFixed(3)

    if (!projected || projected.length === 0 || opacity <= 0.005 || width <= 0 || height <= 0) {
      return
    }

    const layoutKey = `${Math.round(width)}x${Math.round(height)}`
    if (!layoutDirty && lastLayoutKeyRef.current === layoutKey) {
      return
    }
    lastLayoutKeyRef.current = layoutKey

    const isMobile = (typeof window !== 'undefined' ? window.innerWidth : width) < 1024
    if (isMobile) {
      for (let i = 0; i < projected.length; i += 1) {
        const p = projected[i]
        const badge = mobileBadgeRefs.current[p.index]
        if (badge) {
          badge.style.transform = `translate3d(${Math.round(p.ax)}px, ${Math.round(p.ay)}px, 0) translate(-50%, -50%)`
        }
      }
      return
    }

    const leftItems = leftPoolRef.current
    const rightItems = rightPoolRef.current
    let li = 0
    let ri = 0
    for (let i = 0; i < projected.length; i += 1) {
      const p = projected[i]
      if (p.side === 'left') {
        const entry = leftItems[li++]
        entry.ax = p.ax
        entry.ay = p.ay
        entry.targetY = p.ay
        entry.y = p.ay
      } else {
        const entry = rightItems[ri++]
        entry.ax = p.ax
        entry.ay = p.ay
        entry.targetY = p.ay
        entry.y = p.ay
      }
    }

    const minY = Math.max(144, height * 0.16)
    const maxY = Math.min(height - 62, height * 0.89)
    const minGap = height < 760 ? 50 : 60
    resolveNonOverlappingY(leftItems, minY, maxY, minGap)
    resolveNonOverlappingY(rightItems, minY, maxY, minGap)

    const sidePadding = width >= 1280 ? 48 : 24
    const leftEdgeX = sidePadding + (width >= 1280 ? 210 : 172)
    const rightEdgeX = width - sidePadding - (width >= 1280 ? 210 : 172)

    const placeSide = (items, isLeft) => {
      const lx = isLeft ? sidePadding : width - sidePadding
      const elbowX = isLeft ? leftEdgeX : rightEdgeX
      const startX = isLeft ? elbowX + 10 : elbowX - 10

      for (let i = 0; i < items.length; i += 1) {
        const item = items[i]
        const labelEl = labelRefs.current[item.index]
        if (labelEl) {
          labelEl.style.transform = isLeft
            ? `translate3d(${lx}px, ${Math.round(item.y)}px, 0) translateY(-50%)`
            : `translate3d(${lx}px, ${Math.round(item.y)}px, 0) translate(-100%, -50%)`
        }

        const lineEl = lineRefs.current[item.index]
        if (lineEl) {
          lineEl.setAttribute(
            'points',
            `${startX.toFixed(1)},${item.y.toFixed(1)} ${((startX + item.ax) * 0.5).toFixed(1)},${item.y.toFixed(1)} ${item.ax.toFixed(1)},${item.ay.toFixed(1)}`
          )
        }

        const dotEl = dotRefs.current[item.index]
        if (dotEl) {
          dotEl.setAttribute('cx', item.ax.toFixed(1))
          dotEl.setAttribute('cy', item.ay.toFixed(1))
        }
      }
    }

    placeSide(leftItems, true)
    placeSide(rightItems, false)
  }, [])

  useImperativeHandle(overlayRef, () => ({ update }), [update])

  return (
    <div
      ref={rootRef}
      aria-hidden="true"
      data-arch-annotations="true"
      style={{ opacity: 0 }}
      className="pointer-events-none absolute inset-0 z-10 overflow-hidden transition-opacity duration-150"
    >
      {/* Desktop Leader Lines + Callouts */}
      <svg className="hidden lg:block absolute inset-0 w-full h-full">
        {ANNOTATION_ITEMS.map((item) => (
          <g key={item.index}>
            <polyline
              ref={(el) => {
                lineRefs.current[item.index] = el
              }}
              fill="none"
              stroke="#EC963D"
              strokeWidth="1"
              strokeOpacity="0.85"
            />
            <circle
              ref={(el) => {
                dotRefs.current[item.index] = el
              }}
              r="3"
              fill="#EC963D"
            />
          </g>
        ))}
      </svg>

      <div className="hidden lg:block absolute inset-0">
        {ANNOTATION_ITEMS.map((item) => (
          <div
            key={item.index}
            ref={(el) => {
              labelRefs.current[item.index] = el
            }}
            className={`absolute top-0 left-0 max-w-[170px] xl:max-w-[208px] ${
              item.side === 'right' ? 'text-right' : 'text-left'
            }`}
          >
            <span className="block font-display text-[10px] font-medium tracking-[0.22em] text-ksa-orange">
              {item.index}
            </span>
            <span className="block font-display text-xs lg:text-[13px] font-medium tracking-tight text-ksa-ivory leading-snug">
              {item.label}
            </span>
            <span className="hidden lg:block font-sans text-[11px] text-ksa-ivory/75 leading-tight mt-0.5">
              {item.detail}
            </span>
          </div>
        ))}
      </div>

      {/* Mobile & Tablet Compact Numbered Markers + Synchronized Bottom Legend */}
      <div className="lg:hidden absolute inset-0">
        {ANNOTATION_ITEMS.map((item) => (
          <span
            key={item.index}
            ref={(el) => {
              mobileBadgeRefs.current[item.index] = el
            }}
            className="absolute top-0 left-0 inline-flex items-center justify-center w-5 h-5 rounded-full bg-[#080F1C]/90 border border-ksa-orange font-display text-[9px] font-semibold text-ksa-orange"
          >
            {item.index}
          </span>
        ))}

        <div className="absolute bottom-8 inset-x-3 bg-[#080F1C]/88 backdrop-blur-sm border-t border-[#657D95]/35 pt-2 pb-1.5 px-2 grid grid-cols-2 gap-x-3 gap-y-1">
          {ANNOTATION_ITEMS.map((item) => (
            <div key={item.index} className="flex items-baseline gap-1.5 min-w-0">
              <span className="font-display text-[9px] tracking-[0.14em] text-ksa-orange shrink-0">
                {item.index}
              </span>
              <span className="font-sans text-[10px] text-ksa-ivory truncate">{item.label}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
