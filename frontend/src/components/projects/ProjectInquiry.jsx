import { ArrowUpRight, Mail, Phone } from 'lucide-react'
import {
  buildMailtoUrl,
  buildTelUrl,
  buildWhatsAppUrl,
  contactConfig,
  hasConfiguredContact,
  siteConfig,
} from '../../config/siteConfig'
import { WhatsAppIcon } from '../common/ContactIcons'

export default function ProjectInquiry({ project }) {
  const contact = contactConfig
  const isPlaceholder = Boolean(contact.isPlaceholder)
  const anyContact = hasConfiguredContact()

  const whatsappHref = buildWhatsAppUrl(
    contact.whatsappNumber,
    `Hello KSA, I'd like to discuss a project similar to "${project?.title || 'your architectural work'}".`,
    isPlaceholder
  )
  const mailtoHref = buildMailtoUrl(
    contact.email,
    `Project Inquiry: ${project?.title || 'KSA Studio'}`,
    isPlaceholder
  )
  const telHref = buildTelUrl(contact.phone, isPlaceholder)

  const primaryHref = whatsappHref || mailtoHref || telHref || null

  return (
    <section
      aria-labelledby="project-inquiry-heading"
      className="py-16 sm:py-24 bg-ksa-surface"
    >
      <div className="ksa-container">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center justify-between">
          <div className="lg:col-span-7">
            <p className="ksa-eyebrow mb-3">Commission Inquiry</p>
            <h2
              id="project-inquiry-heading"
              className="font-display text-2xl sm:text-4xl font-medium tracking-tight text-ksa-ivory"
            >
              Planning an architectural or interior commission?
            </h2>
            <p className="mt-4 text-sm sm:text-base text-ksa-muted max-w-xl leading-relaxed">
              {siteConfig.contactSection.description}
            </p>
          </div>

          <div className="lg:col-span-5 lg:justify-self-end flex flex-wrap items-center gap-3">
            {anyContact ? (
              <>
                {primaryHref && (
                  <a
                    href={primaryHref}
                    target={primaryHref.startsWith('http') ? '_blank' : undefined}
                    rel={primaryHref.startsWith('http') ? 'noopener noreferrer' : undefined}
                    className="ksa-btn-primary"
                  >
                    {whatsappHref ? (
                      <WhatsAppIcon size={15} strokeWidth={1.75} />
                    ) : (
                      <Mail size={15} strokeWidth={1.75} aria-hidden="true" />
                    )}
                    <span>Start a Project</span>
                    <ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" />
                  </a>
                )}
                {telHref && primaryHref !== telHref && (
                  <a href={telHref} className="ksa-btn-outline">
                    <Phone size={14} strokeWidth={1.75} aria-hidden="true" />
                    <span>{contact.phone}</span>
                  </a>
                )}
              </>
            ) : (
              <div className="space-y-2.5 max-w-md border border-ksa-border bg-ksa-black px-5 py-4">
                <button
                  type="button"
                  disabled
                  aria-disabled="true"
                  className="inline-flex items-center gap-2 border border-ksa-border bg-ksa-surface px-4 py-2 font-display text-[11px] uppercase tracking-[0.18em] text-ksa-muted cursor-not-allowed"
                >
                  <span>Direct Channels Not Configured</span>
                </button>
                <p className="text-xs text-ksa-muted leading-relaxed">
                  Temporary placeholder contact details are shown ({contact.email}, {contact.phone}).
                  External inquiry links activate once final studio contact details are configured.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
