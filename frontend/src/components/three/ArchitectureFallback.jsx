import { useState } from 'react'
import { siteConfig } from '../../config/siteConfig'

const FALLBACK_SOURCES = {
  assembled: {
    desktop: '/architecture/fallback/villa-assembled-desktop.webp',
    mobile: '/architecture/fallback/villa-assembled-mobile.webp',
  },
  hero: {
    desktop: '/architecture/fallback/villa-hero-desktop.webp',
    mobile: '/architecture/fallback/villa-hero-mobile.webp',
  },
}

export default function ArchitectureFallback({ variant = 'assembled', className = '' }) {
  const [failed, setFailed] = useState(false)
  const sources = FALLBACK_SOURCES[variant] || FALLBACK_SOURCES.assembled

  if (failed) {
    return (
      <div
        role="img"
        aria-label="Contemporary two-storey architectural villa study"
        className={`w-full h-full border border-ksa-border bg-ksa-surface flex items-center justify-center px-6 text-center ${className}`}
      >
        <p className="font-display text-xs uppercase tracking-[0.2em] text-ksa-muted">
          {siteConfig.brand.subtitle}
        </p>
      </div>
    )
  }

  return (
    <picture className="block w-full h-full">
      <source
        media="(max-width: 767px)"
        srcSet={sources.mobile}
        type="image/webp"
      />
      <source
        media="(min-width: 768px)"
        srcSet={sources.desktop}
        type="image/webp"
      />
      <img
        src={sources.desktop}
        alt="Contemporary two-storey architectural villa with exposed concrete slabs, walnut vertical timber cladding, floor-to-ceiling glazing, and landscaped basalt plinth"
        width={1600}
        height={900}
        loading="eager"
        decoding="async"
        fetchPriority="high"
        onError={() => setFailed(true)}
        className={`w-full h-full object-contain block select-none bg-transparent ${className}`}
      />
    </picture>
  )
}
