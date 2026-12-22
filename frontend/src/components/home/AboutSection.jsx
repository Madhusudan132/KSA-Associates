import { siteConfig } from '../../config/siteConfig'

export default function AboutSection() {
  const { brand, about, vision } = siteConfig
  const [leadParagraph, ...supportingParagraphs] = about.paragraphs

  return (
    <section
      id="about"
      aria-labelledby="about-studio-heading"
      className="ksa-section-anchor py-20 sm:py-28 lg:py-32 border-b border-ksa-border bg-ksa-black"
    >
      <div className="ksa-container">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-16 items-start">
          {/* Left Sticky/Anchored Architectural Column */}
          <div data-reveal="" className="lg:col-span-5 lg:pr-8">
            <p className="ksa-eyebrow mb-4">02 — Studio</p>
            <h2
              id="about-studio-heading"
              className="font-display text-3xl sm:text-4xl md:text-5xl font-medium tracking-[-0.025em] leading-[1.06] text-ksa-ivory"
            >
              {brand.name}
            </h2>

            <p className="mt-4 font-display text-xs uppercase tracking-[0.2em] text-ksa-muted">
              {brand.subtitle}
            </p>

            {/* Tagline & Vision Rail */}
            <div className="mt-10 pt-8 relative space-y-6">
              <span
                aria-hidden="true"
                data-line-x=""
                className="absolute top-0 left-0 right-0 h-px bg-ksa-border block"
              />
              <div>
                <p className="font-display text-[11px] uppercase tracking-[0.22em] text-ksa-orange">
                  {vision.title}
                </p>
                <p className="mt-3 text-sm sm:text-base text-ksa-muted leading-relaxed">
                  {vision.content}
                </p>
              </div>

              <div className="pt-5 relative">
                <span
                  aria-hidden="true"
                  data-line-x=""
                  className="absolute top-0 left-0 right-0 h-px bg-ksa-border block"
                />
                <p className="font-display text-lg sm:text-xl font-medium tracking-tight text-ksa-ivory">
                  {vision.highlight}
                </p>
              </div>
            </div>
          </div>

          {/* Right Editorial Narrative Column */}
          <div data-reveal-stagger="" className="relative lg:col-span-7 lg:pl-8">
            <span
              aria-hidden="true"
              data-line-y=""
              className="hidden lg:block absolute left-0 top-0 bottom-0 w-px bg-ksa-border"
            />
            <p
              data-reveal-item=""
              className="font-display text-xl sm:text-2xl md:text-[1.6875rem] font-normal tracking-[-0.015em] leading-[1.35] text-ksa-ivory"
            >
              {leadParagraph}
            </p>

            <div className="mt-8 space-y-5">
              {supportingParagraphs.map((paragraph, index) => (
                <p
                  key={index}
                  data-reveal-item=""
                  className="text-base sm:text-[17px] text-ksa-muted leading-[1.75]"
                >
                  {paragraph}
                </p>
              ))}
            </div>

            <blockquote
              data-reveal-item=""
              className="mt-10 sm:mt-12 pl-6 sm:pl-8 py-2 border-l-2 border-ksa-orange"
            >
              <p className="font-display text-xl sm:text-2xl md:text-[1.625rem] font-medium tracking-[-0.02em] leading-[1.3] text-ksa-ivory">
                &ldquo;{about.quote}&rdquo;
              </p>
            </blockquote>
          </div>
        </div>
      </div>
    </section>
  )
}
