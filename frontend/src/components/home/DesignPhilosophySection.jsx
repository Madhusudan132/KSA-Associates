import { siteConfig } from '../../config/siteConfig'

export default function DesignPhilosophySection() {
  const { philosophy } = siteConfig

  return (
    <section
      aria-labelledby="philosophy-heading"
      className="py-20 sm:py-28 lg:py-32 border-b border-ksa-border bg-ksa-surface"
    >
      <div className="ksa-container">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-16 items-start">
          {/* Editorial Manifesto Statement */}
          <div data-reveal="" className="lg:col-span-6">
            <p className="ksa-eyebrow mb-4">{philosophy.label}</p>
            <h2
              id="philosophy-heading"
              className="font-display text-3xl sm:text-5xl lg:text-[3.5rem] font-medium tracking-[-0.03em] leading-[1.04] text-ksa-ivory max-w-[14ch]"
            >
              {philosophy.headline}
            </h2>
            <p className="mt-6 text-base sm:text-lg text-ksa-muted max-w-xl leading-relaxed">
              {philosophy.description}
            </p>
          </div>

          {/* Core Principles Ledger */}
          <div className="lg:col-span-6">
            <p className="font-display text-[11px] uppercase tracking-[0.22em] text-ksa-muted pb-4 border-b border-ksa-border">
              Core Principles
            </p>
            <ol className="divide-y divide-ksa-border border-b border-ksa-border">
              {philosophy.principles.map((principle) => (
                <li
                  key={principle.index}
                  data-reveal=""
                  className="py-6 sm:py-7 flex items-baseline justify-between gap-6 group"
                >
                  <div className="flex items-baseline gap-5 sm:gap-7">
                    <span className="font-display text-xs sm:text-sm tracking-[0.2em] text-ksa-orange shrink-0">
                      {principle.index}
                    </span>
                    <span className="font-display text-xl sm:text-2xl lg:text-[1.6875rem] font-medium tracking-[-0.015em] text-ksa-ivory group-hover:text-ksa-orange transition-colors duration-200">
                      {principle.title}
                    </span>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </div>
    </section>
  )
}
