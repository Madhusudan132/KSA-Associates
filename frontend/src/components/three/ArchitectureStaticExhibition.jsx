import { ASSEMBLY_EXPLOSION_CONFIG } from '../../lib/explosionTimeline'

const ORDERED_LAYERS = [...ASSEMBLY_EXPLOSION_CONFIG].sort(
  (a, b) => Number(a.index) - Number(b.index)
)

export default function ArchitectureStaticExhibition() {
  return (
    <section
      aria-label="Architectural Layer Breakdown"
      className="ksa-hero-midnight border-b border-ksa-border py-16 sm:py-24"
    >
      <div className="ksa-container">
        <div className="max-w-2xl mb-10 sm:mb-12">
          <p className="ksa-eyebrow mb-3">00 — Tectonic Study</p>
          <h2 className="font-display text-2xl sm:text-4xl font-medium tracking-tight text-ksa-ivory">
            Exploded Structural Hierarchy
          </h2>
          <p className="mt-3 text-sm text-ksa-muted leading-relaxed">
            Eight coordinated architectural assemblies compose the contemporary KSA villa—from flat
            cantilevered roof concrete down to the landscaped basalt plinth.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center">
          <div className="lg:col-span-7 border border-ksa-border/70 bg-transparent p-2 sm:p-4">
            <img
              src="/architecture/previews/villa-exploded.webp"
              alt="Exploded architectural diagram separating the villa into roof, upper floor, floor slab, steel frame, glazing, interiors, foundation, and landscape"
              width={1920}
              height={1080}
              loading="lazy"
              decoding="async"
              className="w-full h-auto block object-contain"
            />
          </div>

          <div className="lg:col-span-5 border-t border-l border-ksa-border">
            {ORDERED_LAYERS.map((item) => (
              <div
                key={item.name}
                className="flex items-start gap-4 px-4 py-3.5 border-r border-b border-ksa-border bg-ksa-surface/40"
              >
                <span className="font-display text-xs tracking-[0.18em] text-ksa-orange pt-0.5 shrink-0">
                  {item.index}
                </span>
                <div className="min-w-0">
                  <h3 className="font-display text-sm sm:text-base font-medium text-ksa-ivory">
                    {item.label}
                  </h3>
                  <p className="mt-0.5 font-sans text-xs text-ksa-muted leading-snug">
                    {item.detail}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
