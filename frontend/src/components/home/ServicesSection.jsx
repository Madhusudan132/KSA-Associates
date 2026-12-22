import { ArrowUpRight } from 'lucide-react'
import { siteConfig } from '../../config/siteConfig'
import { useSmoothScroll } from '../../hooks/useSmoothScroll'
import SectionHeading from '../common/SectionHeading'

export default function ServicesSection() {
  const { scrollTo } = useSmoothScroll()

  const handleInquiryClick = (event) => {
    event.preventDefault()
    scrollTo('#contact')
  }

  return (
    <section
      id="services"
      aria-labelledby="services-heading"
      className="ksa-section-anchor py-20 sm:py-28 lg:py-32 border-b border-ksa-border bg-ksa-surface"
    >
      <div className="ksa-container">
        <SectionHeading
          eyebrow="03 — Practice"
          headingId="services-heading"
          title="Our Services"
          description="Integrated architectural, interior, visualization and technical execution capabilities tailored to each site and brief."
        />

        <div data-reveal-stagger="" className="divide-y divide-ksa-border border-b border-ksa-border">
          {siteConfig.services.map((service) => (
            <div
              key={service.slug}
              id={`services-${service.slug}`}
              data-reveal-item=""
              className="ksa-section-anchor group relative py-8 sm:py-10 lg:py-11 px-2 sm:px-4 flex flex-col gap-5 lg:grid lg:grid-cols-[56px_200px_minmax(0,0.9fr)_minmax(0,1.35fr)_44px] xl:grid-cols-[72px_240px_minmax(0,0.9fr)_minmax(0,1.35fr)_44px] lg:gap-6 xl:gap-8 lg:items-center transition-colors duration-300 [@media(hover:hover)]:hover:bg-ksa-black/60 focus-within:bg-ksa-black/60"
            >
              {/* Subtle vertical orange hover/focus rule */}
              <span
                aria-hidden="true"
                className="absolute left-0 top-0 bottom-0 w-[2px] bg-ksa-orange origin-top scale-y-0 [@media(hover:hover)]:group-hover:scale-y-100 group-focus-within:scale-y-100 transition-transform duration-300 ease-out"
              />
              {/* Subtle horizontal orange divider sweep */}
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-0 right-0 bottom-0 h-px bg-ksa-orange/70 origin-left scale-x-0 [@media(hover:hover)]:group-hover:scale-x-100 group-focus-within:scale-x-100 transition-transform duration-350 ease-out"
              />

              <div className="order-1 lg:order-none">
                <span className="font-display text-3xl sm:text-4xl lg:text-[2.5rem] xl:text-5xl font-medium tracking-[-0.03em] text-ksa-muted/60 group-hover:text-ksa-orange group-focus-within:text-ksa-orange transition-colors duration-200 block leading-none">
                  {service.index}
                </span>
              </div>

              <div className="order-3 lg:order-none w-full sm:max-w-[360px] lg:max-w-none aspect-[3/2] overflow-hidden border border-ksa-border bg-ksa-black rounded-none">
                <img
                  src={service.image.src}
                  alt={service.image.alt}
                  width={service.image.width}
                  height={service.image.height}
                  loading="lazy"
                  decoding="async"
                  className="w-full h-full object-cover transition-transform duration-400 ease-out group-hover:scale-[1.04] motion-reduce:transition-none motion-reduce:group-hover:scale-100 block"
                />
              </div>

              <div className="order-2 lg:order-none">
                <h3 className="font-display text-xl sm:text-2xl lg:text-[1.45rem] xl:text-[1.6875rem] font-medium tracking-[-0.015em] leading-[1.18] text-ksa-ivory group-hover:text-white transition-colors">
                  {service.title}
                </h3>
              </div>

              <div className="order-4 lg:order-none">
                <p className="text-sm sm:text-base text-ksa-muted leading-relaxed">
                  {service.description}
                </p>
              </div>

              <div className="order-5 lg:order-none flex lg:justify-end pt-1 lg:pt-0">
                <a
                  href="#contact"
                  onClick={handleInquiryClick}
                  aria-label={`Inquire about ${service.title}`}
                  className="inline-flex items-center justify-center w-10 h-10 border border-ksa-border text-ksa-muted transition-colors duration-300 hover:border-ksa-orange hover:text-ksa-orange focus-visible:border-ksa-orange focus-visible:text-ksa-orange"
                >
                  <ArrowUpRight
                    size={16}
                    strokeWidth={1.75}
                    aria-hidden="true"
                    className="transition-transform duration-300 ease-out [@media(hover:hover)]:group-hover:translate-x-[3px] [@media(hover:hover)]:group-hover:-translate-y-[3px] motion-reduce:transition-none"
                  />
                </a>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
