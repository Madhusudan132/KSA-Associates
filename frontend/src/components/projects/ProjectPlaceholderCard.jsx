import { useEffect, useRef, useState } from 'react'

/**
 * Non-interactive architectural placeholder card used when portfolio slots
 * are awaiting client photography and documentation.
 * Intentionally rendered without links or interactive navigation.
 */
function DraftingSilhouette({ slot, drawn }) {
  if (slot === '02') {
    return (
      <svg
        viewBox="0 0 320 180"
        fill="none"
        aria-hidden="true"
        className={`w-full max-w-[260px] h-auto opacity-80 ${drawn ? 'is-drawn' : ''}`}
      >
        {/* Primary interior elevation / section outlines */}
        <line
          x1="20"
          y1="150"
          x2="300"
          y2="150"
          stroke="#969696"
          strokeWidth="1"
          pathLength="1"
          className="ksa-draft-primary"
        />
        <rect
          x="48"
          y="34"
          width="224"
          height="116"
          stroke="#969696"
          strokeWidth="1"
          pathLength="1"
          className="ksa-draft-primary"
        />
        <rect
          x="70"
          y="64"
          width="54"
          height="86"
          stroke="#ECECE8"
          strokeOpacity="0.5"
          strokeWidth="1"
          pathLength="1"
          className="ksa-draft-primary"
        />
        <path
          d="M142 150V82a20 20 0 0 1 40 0v68"
          stroke="#ECECE8"
          strokeOpacity="0.5"
          strokeWidth="1"
          pathLength="1"
          className="ksa-draft-primary"
        />

        {/* Secondary architectural details & restrained orange accents */}
        <rect
          x="198"
          y="106"
          width="58"
          height="44"
          stroke="#EC963D"
          strokeOpacity="0.78"
          strokeWidth="1"
          pathLength="1"
          className="ksa-draft-detail"
        />
        <line
          x1="198"
          y1="118"
          x2="256"
          y2="118"
          stroke="#EC963D"
          strokeOpacity="0.55"
          strokeWidth="1"
          pathLength="1"
          className="ksa-draft-detail"
        />
        <line
          x1="70"
          y1="88"
          x2="124"
          y2="88"
          stroke="#969696"
          strokeOpacity="0.5"
          strokeWidth="0.75"
          pathLength="1"
          className="ksa-draft-detail"
        />
        <line
          x1="70"
          y1="112"
          x2="124"
          y2="112"
          stroke="#969696"
          strokeOpacity="0.5"
          strokeWidth="0.75"
          pathLength="1"
          className="ksa-draft-detail"
        />
        <line
          x1="34"
          y1="34"
          x2="34"
          y2="150"
          stroke="#EC963D"
          strokeOpacity="0.45"
          strokeWidth="0.75"
          pathLength="1"
          className="ksa-draft-detail"
        />
        <line
          x1="28"
          y1="34"
          x2="40"
          y2="34"
          stroke="#EC963D"
          strokeOpacity="0.6"
          strokeWidth="0.75"
          pathLength="1"
          className="ksa-draft-detail"
        />
        <line
          x1="28"
          y1="150"
          x2="40"
          y2="150"
          stroke="#EC963D"
          strokeOpacity="0.6"
          strokeWidth="0.75"
          pathLength="1"
          className="ksa-draft-detail"
        />
      </svg>
    )
  }

  return (
    <svg
      viewBox="0 0 320 180"
      fill="none"
      aria-hidden="true"
      className={`w-full max-w-[260px] h-auto opacity-80 ${drawn ? 'is-drawn' : ''}`}
    >
      {/* Primary residence elevation outlines */}
      <line
        x1="20"
        y1="150"
        x2="300"
        y2="150"
        stroke="#969696"
        strokeWidth="1"
        pathLength="1"
        className="ksa-draft-primary"
      />
      <rect
        x="52"
        y="88"
        width="96"
        height="62"
        stroke="#ECECE8"
        strokeOpacity="0.5"
        strokeWidth="1"
        pathLength="1"
        className="ksa-draft-primary"
      />
      <polygon
        points="148,150 148,66 206,36 264,66 264,150"
        stroke="#ECECE8"
        strokeOpacity="0.55"
        strokeWidth="1"
        pathLength="1"
        className="ksa-draft-primary"
      />

      {/* Secondary architectural details & restrained orange accents */}
      <rect
        x="134"
        y="82"
        width="142"
        height="10"
        stroke="#EC963D"
        strokeOpacity="0.78"
        strokeWidth="1"
        pathLength="1"
        className="ksa-draft-detail"
      />
      <rect
        x="74"
        y="106"
        width="52"
        height="44"
        stroke="#969696"
        strokeOpacity="0.55"
        strokeWidth="1"
        pathLength="1"
        className="ksa-draft-detail"
      />
      <polygon
        points="178,92 206,52 234,92"
        stroke="#EC963D"
        strokeOpacity="0.65"
        strokeWidth="1"
        pathLength="1"
        className="ksa-draft-detail"
      />
      <line
        x1="206"
        y1="52"
        x2="206"
        y2="92"
        stroke="#EC963D"
        strokeOpacity="0.45"
        strokeWidth="0.75"
        pathLength="1"
        className="ksa-draft-detail"
      />
      <line
        x1="52"
        y1="30"
        x2="264"
        y2="30"
        stroke="#969696"
        strokeOpacity="0.35"
        strokeWidth="0.75"
        pathLength="1"
        className="ksa-draft-detail"
      />
      <line
        x1="52"
        y1="25"
        x2="52"
        y2="35"
        stroke="#969696"
        strokeOpacity="0.5"
        strokeWidth="0.75"
        pathLength="1"
        className="ksa-draft-detail"
      />
      <line
        x1="264"
        y1="25"
        x2="264"
        y2="35"
        stroke="#969696"
        strokeOpacity="0.5"
        strokeWidth="0.75"
        pathLength="1"
        className="ksa-draft-detail"
      />
    </svg>
  )
}

export default function ProjectPlaceholderCard({ placeholder }) {
  const slot = placeholder?.slot || '01'
  const label = placeholder?.label || 'More Projects Coming Soon'
  const note = placeholder?.note || ''
  const cardRef = useRef(null)
  const [drawn, setDrawn] = useState(() => {
    if (typeof window === 'undefined') return true
    return (
      typeof IntersectionObserver === 'undefined' ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    )
  })

  useEffect(() => {
    if (drawn || !cardRef.current || typeof IntersectionObserver === 'undefined') {
      return undefined
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setDrawn(true)
          observer.disconnect()
        }
      },
      { threshold: 0.22 }
    )

    observer.observe(cardRef.current)
    return () => observer.disconnect()
  }, [drawn])

  return (
    <article
      ref={cardRef}
      data-reveal-item=""
      aria-label={label}
      className="border border-dashed border-ksa-border bg-ksa-black flex flex-col justify-between select-none"
    >
      {/* Architectural Drafting Frame */}
      <div className="relative aspect-[4/3] w-full bg-[#090909] border-b border-dashed border-ksa-border overflow-hidden flex flex-col items-center justify-center gap-4 p-6 sm:p-8">
        {/* Subtle orthogonal drafting grid */}
        <div
          aria-hidden="true"
          className="absolute inset-0 opacity-[0.12]"
          style={{
            backgroundImage:
              'linear-gradient(to right, #969696 1px, transparent 1px), linear-gradient(to bottom, #969696 1px, transparent 1px)',
            backgroundSize: '40px 40px',
          }}
        />

        {/* Corner registration marks */}
        <span
          aria-hidden="true"
          className="absolute top-4 left-4 w-4 h-4 border-t border-l border-ksa-orange/60"
        />
        <span
          aria-hidden="true"
          className="absolute top-4 right-4 w-4 h-4 border-t border-r border-ksa-orange/60"
        />
        <span
          aria-hidden="true"
          className="absolute bottom-4 left-4 w-4 h-4 border-b border-l border-ksa-orange/60"
        />
        <span
          aria-hidden="true"
          className="absolute bottom-4 right-4 w-4 h-4 border-b border-r border-ksa-orange/60"
        />

        <div className="relative z-10 w-full flex flex-col items-center justify-center gap-3">
          <DraftingSilhouette slot={slot} drawn={drawn} />
          <p className="font-display text-[11px] uppercase tracking-[0.26em] text-ksa-orange">
            Archive Slot · {slot}
          </p>
        </div>
      </div>

      {/* Metadata Footer */}
      <div className="p-6 sm:p-8 flex flex-col justify-between gap-5">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-display text-[11px] uppercase tracking-[0.2em] text-ksa-muted">
              Portfolio Archive
            </span>
            <span className="font-display text-[10px] uppercase tracking-[0.18em] text-ksa-muted border border-ksa-border px-2 py-0.5">
              Upcoming
            </span>
          </div>

          <h3 className="font-display text-xl sm:text-2xl font-medium tracking-tight text-ksa-ivory/85">
            {label}
          </h3>

          {note && (
            <p className="text-sm text-ksa-muted leading-relaxed">
              {note}
            </p>
          )}
        </div>

        <div className="pt-4 border-t border-dashed border-ksa-border flex items-center justify-between">
          <span className="font-display text-[11px] uppercase tracking-[0.2em] text-ksa-muted">
            Documentation Pending
          </span>
          <span
            aria-hidden="true"
            className="w-2 h-2 bg-ksa-orange/60 inline-block"
          />
        </div>
      </div>
    </article>
  )
}
