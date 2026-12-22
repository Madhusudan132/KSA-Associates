import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { buildWhatsAppUrl, contactConfig, siteConfig } from '../../config/siteConfig'
import { WhatsAppIcon } from './ContactIcons'

export default function WhatsAppButton() {
  const location = useLocation()
  const isHomePage = location.pathname === '/'
  const [heroActive, setHeroActive] = useState(isHomePage)

  const whatsappHref = buildWhatsAppUrl(
    contactConfig.whatsappNumber,
    contactConfig.whatsappPrefilledMessage,
    contactConfig.isPlaceholder
  )
  const isDisabled = Boolean(contactConfig.isPlaceholder || !whatsappHref)

  useEffect(() => {
    if (!isHomePage || typeof window === 'undefined') return undefined

    const heroEl = document.getElementById('hero')
    if (!heroEl || typeof IntersectionObserver === 'undefined') {
      return undefined
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        setHeroActive(Boolean(entry?.isIntersecting))
      },
      { threshold: 0.08 }
    )

    observer.observe(heroEl)
    return () => observer.disconnect()
  }, [isHomePage])

  const hiddenDuringExhibition = isHomePage && heroActive

  const sharedWrapperClasses = `fixed bottom-[calc(env(safe-area-inset-bottom,0px)+5.25rem)] right-5 sm:bottom-[calc(env(safe-area-inset-bottom,0px)+4.75rem)] sm:right-6 z-40 w-14 h-14 transition-all duration-300 ease-out motion-reduce:transition-none ${
    hiddenDuringExhibition
      ? 'opacity-0 translate-y-3 pointer-events-none motion-reduce:translate-y-0'
      : 'opacity-100 translate-y-0 pointer-events-auto'
  }`

  const circleBaseClasses =
    'relative w-14 h-14 rounded-full bg-[#25D366] text-white inline-flex items-center justify-center shadow-[0_0_20px_rgba(37,211,102,0.42),0_8px_18px_rgba(0,0,0,0.45)] transition-[transform,box-shadow] duration-300 ease-out [@media(hover:hover)]:hover:scale-[1.05] [@media(hover:hover)]:hover:shadow-[0_0_26px_rgba(37,211,102,0.55),0_10px_22px_rgba(0,0,0,0.5)] motion-reduce:transition-none motion-reduce:hover:scale-100 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#25D366]'

  const glowHalo = (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute -inset-1 rounded-full bg-[#25D366]/20"
    />
  )

  if (isDisabled) {
    return (
      <div className={sharedWrapperClasses}>
        {glowHalo}
        <button
          type="button"
          disabled
          aria-disabled="true"
          aria-hidden={hiddenDuringExhibition}
          tabIndex={-1}
          title="WhatsApp contact is not configured yet"
          aria-label={`WhatsApp contact for ${siteConfig.brand.shortName} is not configured`}
          className={`${circleBaseClasses} cursor-not-allowed`}
        >
<WhatsAppIcon size={30} className="text-white shrink-0" />
        </button>
      </div>
    )
  }

  return (
    <div className={sharedWrapperClasses}>
      {glowHalo}
      <a
        href={whatsappHref}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Chat with ${siteConfig.brand.shortName} on WhatsApp`}
        tabIndex={hiddenDuringExhibition ? -1 : 0}
        aria-hidden={hiddenDuringExhibition}
        className={`${circleBaseClasses} cursor-pointer`}
      >
<WhatsAppIcon size={30} className="text-white shrink-0" />
      </a>
    </div>
  )
}
