import { ArrowUp, Mail, MapPin, Phone } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  buildInstagramUrl,
  buildMailtoUrl,
  buildTelUrl,
  buildWhatsAppUrl,
  contactConfig,
  siteConfig,
} from '../../config/siteConfig'
import { useSmoothScroll } from '../../hooks/useSmoothScroll'
import { InstagramIcon, WhatsAppIcon } from '../common/ContactIcons'

export default function Footer() {
  const location = useLocation()
  const navigate = useNavigate()
  const { scrollTo, scrollToTop } = useSmoothScroll()

  const isHomePage = location.pathname === '/'
  const contact = contactConfig
  const isPlaceholder = Boolean(contact.isPlaceholder)

  const mailtoHref = buildMailtoUrl(contact.email, 'Project Inquiry — KSA', isPlaceholder)
  const telHref = buildTelUrl(contact.phone, isPlaceholder)
  const whatsappHref = buildWhatsAppUrl(
    contact.whatsappNumber,
    contact.whatsappPrefilledMessage,
    isPlaceholder
  )
  const instagramHref = buildInstagramUrl(
    contact.instagramUrl,
    contact.instagramUsername,
    isPlaceholder
  )

  const handleLinkClick = (event, item) => {
    event.preventDefault()
    if (isHomePage) {
      if (item.id === 'hero') {
        scrollToTop()
      } else {
        scrollTo(item.href)
      }
      return
    }
    navigate(`/${item.href}`)
  }

  const handleHrefClick = (event, href) => {
    event.preventDefault()
    if (isHomePage) {
      scrollTo(href)
      return
    }
    navigate(`/${href}`)
  }

  return (
    <footer className="bg-ksa-black border-t border-ksa-border text-ksa-ivory">
      <div className="ksa-container">
        {/* Top Architectural Grid Row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 border-b border-ksa-border">
          {/* Brand Column */}
          <div className="lg:col-span-4 py-10 lg:py-12 sm:pr-7 lg:pr-8 sm:border-r border-ksa-border flex flex-col justify-between gap-6">
            <div>
              <a
                href="#hero"
                onClick={(event) => {
                  event.preventDefault()
                  if (isHomePage) scrollToTop()
                  else navigate('/')
                }}
                aria-label={`${siteConfig.brand.name} — Back to top`}
                className="inline-block"
              >
                <img
                  src={siteConfig.brand.logoSrc}
                  alt={siteConfig.brand.logoAlt}
                  width={480}
                  height={267}
                  className="h-11 w-auto object-contain block"
                />
              </a>
              <p className="mt-5 font-display text-sm uppercase tracking-[0.16em] text-ksa-ivory">
                {siteConfig.brand.name}
              </p>
              <p className="mt-2 text-xs tracking-[0.14em] uppercase text-ksa-muted">
                {siteConfig.brand.subtitle}
              </p>
            </div>

            <p className="text-sm text-ksa-muted max-w-sm leading-relaxed">
              {siteConfig.vision.highlight}
            </p>
          </div>

          {/* Navigation Column */}
          <div className="lg:col-span-2 py-10 lg:py-12 sm:pl-7 lg:px-7 border-t sm:border-t-0 lg:border-r border-ksa-border">
            <p className="ksa-eyebrow mb-5">Navigation</p>
            <ul className="space-y-3">
              {siteConfig.navigation.items.map((item) => (
                <li key={item.id}>
                  <a
                    href={item.href}
                    onClick={(event) => handleLinkClick(event, item)}
                    className="text-sm text-ksa-muted hover:text-ksa-ivory transition-colors inline-flex items-center gap-2"
                  >
                    <span>{item.label}</span>
                  </a>
                </li>
              ))}
            </ul>
          </div>

          {/* Services Column */}
          <div className="lg:col-span-3 py-10 lg:py-12 sm:pr-7 lg:px-7 border-t lg:border-t-0 sm:border-r border-ksa-border">
            <p className="ksa-eyebrow mb-5">Services</p>
            <ul className="space-y-3">
              {siteConfig.services.map((service) => (
                <li key={service.slug}>
                  <a
                    href={`#services-${service.slug}`}
                    onClick={(event) => handleHrefClick(event, `#services-${service.slug}`)}
                    className="text-sm text-ksa-muted hover:text-ksa-ivory transition-colors inline-flex items-baseline gap-2.5"
                  >
                    <span className="font-display text-[11px] text-ksa-orange">{service.index}</span>
                    <span>{service.title}</span>
                  </a>
                </li>
              ))}
            </ul>
          </div>

          {/* Contact & Social Column */}
          <div className="lg:col-span-3 py-10 lg:py-12 sm:pl-7 lg:pl-7 border-t lg:border-t-0 border-ksa-border flex flex-col justify-between gap-6">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-5">
                <p className="ksa-eyebrow">Studio Inquiries</p>
                {isPlaceholder && (
                  <span className="border border-ksa-border px-2 py-0.5 font-display text-[10px] uppercase tracking-[0.16em] text-ksa-muted">
                    Not Configured
                  </span>
                )}
              </div>

              <div className="space-y-3 text-sm text-ksa-muted">
                <p className="text-ksa-ivory font-medium">{contact.firmName}</p>

                <p>
                  {telHref ? (
                    <a
                      href={telHref}
                      aria-label={`Call ${contact.firmName}`}
                      className="inline-flex items-center gap-2 hover:text-ksa-ivory transition-colors"
                    >
                      <Phone size={14} strokeWidth={1.75} className="text-ksa-orange shrink-0" aria-hidden="true" />
                      <span>{contact.phone}</span>
                    </a>
                  ) : (
                    <span className="inline-flex items-center gap-2 text-ksa-muted cursor-not-allowed">
                      <Phone size={14} strokeWidth={1.75} className="text-ksa-orange/70 shrink-0" aria-hidden="true" />
                      <span>{contact.phone}</span>
                    </span>
                  )}
                </p>

                <p>
                  {whatsappHref ? (
                    <a
                      href={whatsappHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Chat with ${contact.firmName} on WhatsApp`}
                      className="inline-flex items-center gap-2 hover:text-ksa-ivory transition-colors"
                    >
                      <WhatsAppIcon size={14} strokeWidth={1.75} className="text-ksa-orange shrink-0" />
                      <span>{contact.whatsappDisplay}</span>
                    </a>
                  ) : (
                    <span className="inline-flex items-center gap-2 text-ksa-muted cursor-not-allowed">
                      <WhatsAppIcon size={14} strokeWidth={1.75} className="text-ksa-orange/70 shrink-0" />
                      <span>WhatsApp: {contact.whatsappDisplay}</span>
                    </span>
                  )}
                </p>

                <p>
                  {mailtoHref ? (
                    <a
                      href={mailtoHref}
                      aria-label={`Email ${contact.firmName}`}
                      className="inline-flex items-center gap-2 hover:text-ksa-ivory transition-colors break-all"
                    >
                      <Mail size={14} strokeWidth={1.75} className="text-ksa-orange shrink-0" aria-hidden="true" />
                      <span>{contact.email}</span>
                    </a>
                  ) : (
                    <span className="inline-flex items-center gap-2 text-ksa-muted cursor-not-allowed break-all">
                      <Mail size={14} strokeWidth={1.75} className="text-ksa-orange/70 shrink-0" aria-hidden="true" />
                      <span>{contact.email}</span>
                    </span>
                  )}
                </p>

                <p>
                  {instagramHref ? (
                    <a
                      href={instagramHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Instagram ${contact.instagramUsername}`}
                      className="inline-flex items-center gap-2 hover:text-ksa-ivory transition-colors"
                    >
                      <InstagramIcon size={14} strokeWidth={1.75} className="text-ksa-orange shrink-0" />
                      <span>{contact.instagramUsername}</span>
                    </a>
                  ) : (
                    <span className="inline-flex items-center gap-2 text-ksa-muted cursor-not-allowed">
                      <InstagramIcon size={14} strokeWidth={1.75} className="text-ksa-orange/70 shrink-0" />
                      <span>{contact.instagramUsername}</span>
                    </span>
                  )}
                </p>

                <p className="inline-flex items-start gap-2 leading-relaxed">
                  <MapPin size={14} strokeWidth={1.75} className="mt-1 text-ksa-orange/80 shrink-0" aria-hidden="true" />
                  <span>{contact.location}</span>
                </p>

                {isPlaceholder && (
                  <p className="pt-2 border-t border-ksa-border text-xs text-ksa-muted/90 leading-relaxed">
                    Placeholder contact details shown. External links are disabled until studio
                    contact details are configured.
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Bottom Copyright & Back-to-Top Row (extra bottom clearance for floating WhatsApp button) */}
        <div className="pt-6 pb-24 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-ksa-muted">
          <p>
            &copy; {siteConfig.brand.copyrightYear} {siteConfig.brand.name}. All rights reserved.
          </p>

          <button
            type="button"
            onClick={scrollToTop}
            className="inline-flex items-center gap-2 font-display text-xs uppercase tracking-[0.18em] text-ksa-ivory hover:text-ksa-orange transition-colors cursor-pointer"
          >
            <span>Back to Top</span>
            <ArrowUp size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </div>
    </footer>
  )
}
