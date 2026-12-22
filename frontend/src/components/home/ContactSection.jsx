import { ArrowUpRight, Mail, MapPin, Phone } from 'lucide-react'
import {
  buildInstagramUrl,
  buildMailtoUrl,
  buildTelUrl,
  buildWhatsAppUrl,
  contactConfig,
  siteConfig,
} from '../../config/siteConfig'
import { InstagramIcon, WhatsAppIcon } from '../common/ContactIcons'

export default function ContactSection() {
  const { contactSection } = siteConfig
  const contact = contactConfig
  const isPlaceholder = Boolean(contact.isPlaceholder)

  const mailtoHref = buildMailtoUrl(contact.email, 'Project Inquiry — KSA', isPlaceholder)
  const telHref = buildTelUrl(contact.phone, isPlaceholder)
  const projectWhatsAppUrl = buildWhatsAppUrl(
    contact.whatsappNumber,
    contact.whatsappPrefilledMessage,
    isPlaceholder
  )
  const instagramHref = buildInstagramUrl(
    contact.instagramUrl,
    contact.instagramUsername,
    isPlaceholder
  )

  const primaryHref = projectWhatsAppUrl || mailtoHref || telHref || instagramHref || null
  const isExternalPrimary = Boolean(
    primaryHref && (primaryHref.startsWith('http://') || primaryHref.startsWith('https://'))
  )

  return (
    <section
      id="contact"
      aria-labelledby="contact-heading"
      className="ksa-section-anchor py-20 sm:py-28 lg:py-32 bg-ksa-black"
    >
      <div className="ksa-container">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-16 items-start">
          {/* Left Collaboration Statement */}
          <div data-reveal="" className="lg:col-span-7">
            <p className="ksa-eyebrow mb-4">04 — {contactSection.label}</p>
            <h2
              id="contact-heading"
              className="font-display text-3xl sm:text-5xl lg:text-[3.5rem] font-medium tracking-[-0.03em] leading-[1.05] text-ksa-ivory max-w-[15ch]"
            >
              {contactSection.headline}
            </h2>
            <p className="mt-6 text-base sm:text-lg text-ksa-muted max-w-xl leading-relaxed">
              {contactSection.description}
            </p>

            <div className="mt-9">
              {primaryHref ? (
                <a
                  href={primaryHref}
                  target={isExternalPrimary ? '_blank' : undefined}
                  rel={isExternalPrimary ? 'noopener noreferrer' : undefined}
                  className="ksa-btn-primary"
                >
                  <span>{contactSection.ctaLabel}</span>
                  <ArrowUpRight size={15} strokeWidth={1.75} aria-hidden="true" />
                </a>
              ) : (
                <div className="space-y-3">
                  <button
                    type="button"
                    disabled
                    aria-disabled="true"
                    className="inline-flex items-center gap-2.5 border border-ksa-border bg-ksa-surface px-6 py-3.5 font-display text-xs uppercase tracking-[0.18em] text-ksa-muted cursor-not-allowed opacity-80"
                  >
                    <span>{contactSection.ctaLabel} — Not Configured</span>
                  </button>
                  <p className="text-xs text-ksa-muted max-w-md leading-relaxed">
                    Temporary studio contact details are displayed. External actions activate once
                    live studio contact details are configured in environment settings.
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Right Studio Contact Channels Card */}
          <div
            data-reveal=""
            className="lg:col-span-5 border border-ksa-border bg-ksa-surface p-7 sm:p-9"
          >
            <div className="relative flex flex-wrap items-center justify-between gap-2 pb-4">
              <p className="font-display text-[11px] uppercase tracking-[0.22em] text-ksa-orange">
                Direct Studio Channels
              </p>
              {isPlaceholder && (
                <span className="border border-ksa-border bg-ksa-black px-2.5 py-1 font-display text-[10px] uppercase tracking-[0.18em] text-ksa-muted">
                  Placeholder · Not Configured
                </span>
              )}
              <span
                aria-hidden="true"
                data-line-x=""
                className="absolute bottom-0 left-0 right-0 h-px bg-ksa-border block"
              />
            </div>

            <div className="py-4 border-b border-ksa-border">
              <span className="block font-display text-[11px] uppercase tracking-[0.2em] text-ksa-muted mb-1">
                Practice
              </span>
              <p className="text-sm sm:text-base font-medium text-ksa-ivory">{contact.firmName}</p>
            </div>

            <ul data-reveal-stagger="" className="divide-y divide-ksa-border">
              <li data-reveal-item="" className="py-4">
                <span className="block font-display text-[11px] uppercase tracking-[0.2em] text-ksa-muted mb-1.5">
                  Phone
                </span>
                {telHref ? (
                  <a
                    href={telHref}
                    aria-label={`Call ${contact.firmName} at ${contact.phone}`}
                    className="inline-flex items-center gap-2.5 text-sm sm:text-base text-ksa-ivory hover:text-ksa-orange transition-colors"
                  >
                    <Phone size={15} strokeWidth={1.75} className="text-ksa-orange shrink-0" aria-hidden="true" />
                    <span>{contact.phone}</span>
                  </a>
                ) : (
                  <span
                    aria-disabled="true"
                    className="inline-flex items-center gap-2.5 text-sm sm:text-base text-ksa-muted cursor-not-allowed"
                  >
                    <Phone size={15} strokeWidth={1.75} className="text-ksa-orange/70 shrink-0" aria-hidden="true" />
                    <span>{contact.phone}</span>
                  </span>
                )}
              </li>

              <li data-reveal-item="" className="py-4">
                <span className="block font-display text-[11px] uppercase tracking-[0.2em] text-ksa-muted mb-1.5">
                  WhatsApp
                </span>
                {projectWhatsAppUrl ? (
                  <a
                    href={projectWhatsAppUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Message ${contact.firmName} on WhatsApp`}
                    className="inline-flex items-center gap-2.5 text-sm sm:text-base text-ksa-ivory hover:text-ksa-orange transition-colors"
                  >
                    <WhatsAppIcon size={15} strokeWidth={1.75} className="text-ksa-orange shrink-0" />
                    <span>{contact.whatsappDisplay}</span>
                    <ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" />
                  </a>
                ) : (
                  <span
                    aria-disabled="true"
                    className="inline-flex items-center gap-2.5 text-sm sm:text-base text-ksa-muted cursor-not-allowed"
                  >
                    <WhatsAppIcon size={15} strokeWidth={1.75} className="text-ksa-orange/70 shrink-0" />
                    <span>{contact.whatsappDisplay}</span>
                  </span>
                )}
              </li>

              <li data-reveal-item="" className="py-4">
                <span className="block font-display text-[11px] uppercase tracking-[0.2em] text-ksa-muted mb-1.5">
                  Email
                </span>
                {mailtoHref ? (
                  <a
                    href={mailtoHref}
                    aria-label={`Email ${contact.firmName} at ${contact.email}`}
                    className="inline-flex items-center gap-2.5 text-sm sm:text-base text-ksa-ivory hover:text-ksa-orange transition-colors break-all"
                  >
                    <Mail size={15} strokeWidth={1.75} className="text-ksa-orange shrink-0" aria-hidden="true" />
                    <span>{contact.email}</span>
                  </a>
                ) : (
                  <span
                    aria-disabled="true"
                    className="inline-flex items-center gap-2.5 text-sm sm:text-base text-ksa-muted cursor-not-allowed break-all"
                  >
                    <Mail size={15} strokeWidth={1.75} className="text-ksa-orange/70 shrink-0" aria-hidden="true" />
                    <span>{contact.email}</span>
                  </span>
                )}
              </li>

              <li data-reveal-item="" className="py-4">
                <span className="block font-display text-[11px] uppercase tracking-[0.2em] text-ksa-muted mb-1.5">
                  Instagram
                </span>
                {instagramHref ? (
                  <a
                    href={instagramHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Visit ${contact.firmName} on Instagram (${contact.instagramUsername})`}
                    className="inline-flex items-center gap-2.5 text-sm sm:text-base text-ksa-ivory hover:text-ksa-orange transition-colors"
                  >
                    <InstagramIcon size={15} strokeWidth={1.75} className="text-ksa-orange shrink-0" />
                    <span>{contact.instagramUsername}</span>
                    <ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" />
                  </a>
                ) : (
                  <span
                    aria-disabled="true"
                    className="inline-flex items-center gap-2.5 text-sm sm:text-base text-ksa-muted cursor-not-allowed"
                  >
                    <InstagramIcon size={15} strokeWidth={1.75} className="text-ksa-orange/70 shrink-0" />
                    <span>{contact.instagramUsername}</span>
                  </span>
                )}
              </li>

              <li data-reveal-item="" className="pt-4">
                <span className="block font-display text-[11px] uppercase tracking-[0.2em] text-ksa-muted mb-1.5">
                  Location
                </span>
                <p className="inline-flex items-start gap-2.5 text-sm sm:text-base text-ksa-ivory/90 leading-relaxed">
                  <MapPin size={15} strokeWidth={1.75} className="mt-1 text-ksa-orange/80 shrink-0" aria-hidden="true" />
                  <span>{contact.location}</span>
                </p>
              </li>
            </ul>
          </div>
        </div>
      </div>
    </section>
  )
}
