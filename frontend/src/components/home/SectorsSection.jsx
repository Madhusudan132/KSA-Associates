import { siteConfig } from '../../config/siteConfig'

export default function SectorsSection() {
  return (
    <section
      aria-labelledby="sectors-heading"
      className="py-16 sm:py-24 lg:py-28 border-b border-ksa-border bg-ksa-black"
    >
      <div className="ksa-container">
        <div
          data-reveal=""
          className="pb-8 sm:pb-10 border-b border-ksa-border flex flex-col sm:flex-row sm:items-end justify-between gap-4"
        >
          <div>
            <p className="ksa-eyebrow mb-3">Practice Sectors</p>
            <h2
              id="sectors-heading"
              className="font-display text-2xl sm:text-3xl md:text-4xl font-medium tracking-[-0.02em] text-ksa-ivory"
            >
              Environments Across Two Primary Sectors
            </h2>
          </div>
          <p className="font-display text-[11px] uppercase tracking-[0.22em] text-ksa-muted">
            Spatial Typologies · Residential &amp; Commercial
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-ksa-border border-b border-ksa-border">
          {siteConfig.sectors.map((sector, index) => (
            <div
              key={sector.id}
              data-reveal=""
              className="group py-10 sm:py-12 md:px-10 first:md:pl-0 last:md:pr-0 flex flex-col justify-between gap-8"
            >
              <div className="flex items-center justify-between gap-4">
                <span className="font-display text-xs uppercase tracking-[0.24em] text-ksa-orange">
                  Sector 0{index + 1}
                </span>
                <span className="font-display text-[11px] uppercase tracking-[0.2em] text-ksa-muted">
                  Typology
                </span>
              </div>

              <div className="space-y-8">
                <div>
                  <h3 className="font-display text-3xl sm:text-4xl lg:text-5xl font-medium tracking-[-0.03em] text-ksa-ivory">
                    {sector.label}
                  </h3>
                  <p className="mt-4 text-base sm:text-lg text-ksa-muted leading-relaxed">
                    {sector.description}
                  </p>
                </div>

                <div className="w-full aspect-[4/3] overflow-hidden border border-ksa-border bg-ksa-surface rounded-none">
                  <img
                    src={sector.image.src}
                    alt={sector.image.alt}
                    width={sector.image.width}
                    height={sector.image.height}
                    loading="lazy"
                    decoding="async"
                    className="w-full h-full object-cover transition-transform duration-400 ease-out group-hover:scale-[1.04] motion-reduce:transition-none motion-reduce:group-hover:scale-100 block"
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
