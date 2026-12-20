import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown, Menu, X } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router-dom'
import { siteConfig } from '../../config/siteConfig'
import { useSmoothScroll } from '../../hooks/useSmoothScroll'

const SECTION_IDS = ['hero', 'work', 'about', 'services', 'contact']

export default function Navbar() {
  const location = useLocation()
  const navigate = useNavigate()
  const { scrollTo, scrollToTop, lockScroll, unlockScroll } = useSmoothScroll()

  const [scrolled, setScrolled] = useState(false)
  const [activeSection, setActiveSection] = useState('hero')
  const [servicesOpen, setServicesOpen] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [mobileServicesOpen, setMobileServicesOpen] = useState(false)

  const dropdownRef = useRef(null)
  const servicesTriggerRef = useRef(null)
  const dropdownItemRefs = useRef([])
  const mobileToggleRef = useRef(null)
  const hoverTimerRef = useRef(null)
  const hoverOpenedAtRef = useRef(0)

  const isHomePage = location.pathname === '/'

  // Track page scroll for transparent -> solid black transition
  useEffect(() => {
    const onScroll = () => {
      setScrolled(window.scrollY > 24)
    }
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  // Track active section on HomePage
  useEffect(() => {
    if (!isHomePage) return undefined

    const handleActiveByScroll = () => {
      if (window.scrollY < 80) {
        setActiveSection('hero')
        return
      }
      const probe = window.scrollY + window.innerHeight * 0.35
      let current = 'hero'
      for (const id of SECTION_IDS) {
        const el = document.getElementById(id)
        if (el && el.offsetTop <= probe) {
          current = id
        }
      }
      setActiveSection(current)
    }

    handleActiveByScroll()
    window.addEventListener('scroll', handleActiveByScroll, { passive: true })
    window.addEventListener('resize', handleActiveByScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', handleActiveByScroll)
      window.removeEventListener('resize', handleActiveByScroll)
    }
  }, [isHomePage])

  // Lock background scroll while mobile menu is open
  useEffect(() => {
    if (mobileOpen) {
      lockScroll()
    } else {
      unlockScroll()
    }
    return () => unlockScroll()
  }, [mobileOpen, lockScroll, unlockScroll])

  // Close mobile drawer automatically if viewport widens to desktop
  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth >= 1024 && mobileOpen) {
        setMobileOpen(false)
      }
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [mobileOpen])

  // Dismiss desktop Services dropdown on outside click or Escape
  useEffect(() => {
    if (!servicesOpen) return undefined

    const handlePointerDown = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setServicesOpen(false)
      }
    }

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setServicesOpen(false)
        servicesTriggerRef.current?.focus()
      }
    }

    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [servicesOpen])

  // Dismiss mobile drawer on Escape
  useEffect(() => {
    if (!mobileOpen) return undefined
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setMobileOpen(false)
        mobileToggleRef.current?.focus()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [mobileOpen])

  const closeAllMenus = useCallback(() => {
    setServicesOpen(false)
    setMobileOpen(false)
  }, [])

  const handleAnchorNavigation = useCallback(
    (event, href, sectionId) => {
      event.preventDefault()
      const wasMobileOpen = mobileOpen
      closeAllMenus()

      if (wasMobileOpen) {
        unlockScroll()
      }

      if (isHomePage) {
        if (sectionId === 'hero') {
          scrollToTop()
        } else {
          scrollTo(href)
        }
        return
      }

      navigate(`/${href}`)
    },
    [closeAllMenus, isHomePage, mobileOpen, navigate, scrollTo, scrollToTop, unlockScroll]
  )

  const handleLogoClick = (event) => {
    event.preventDefault()
    const wasMobileOpen = mobileOpen
    closeAllMenus()
    if (wasMobileOpen) {
      unlockScroll()
    }
    if (isHomePage) {
      scrollToTop()
    } else {
      navigate('/')
    }
  }

  const handleDropdownTriggerKeyDown = (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setServicesOpen(true)
      requestAnimationFrame(() => dropdownItemRefs.current[0]?.focus())
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      setServicesOpen((prev) => !prev)
    }
  }

  const handleDropdownItemKeyDown = (event, index) => {
    const count = siteConfig.services.length
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      dropdownItemRefs.current[(index + 1) % count]?.focus()
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      dropdownItemRefs.current[(index - 1 + count) % count]?.focus()
    } else if (event.key === 'Home') {
      event.preventDefault()
      dropdownItemRefs.current[0]?.focus()
    } else if (event.key === 'End') {
      event.preventDefault()
      dropdownItemRefs.current[count - 1]?.focus()
    }
  }

  const clearHoverTimer = () => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
  }

  const isNavItemActive = (id) => {
    if (!isHomePage) {
      return (
        id === 'work' &&
        (location.pathname.startsWith('/projects') || location.pathname.startsWith('/work'))
      )
    }
    return activeSection === id
  }

  const whatsAppHref = siteConfig.contact.whatsappHref
  const showMidnightHeader = isHomePage && scrolled && !mobileOpen && activeSection === 'hero'
  const showSolidBg = scrolled || mobileOpen || !isHomePage

  const renderCta = (className = 'ksa-btn-primary', onAfterClick) => {
    if (whatsAppHref) {
      return (
        <a
          href={whatsAppHref}
          target="_blank"
          rel="noopener noreferrer"
          onClick={onAfterClick}
          className={className}
        >
          {siteConfig.navigation.ctaLabel}
        </a>
      )
    }

    return (
      <a
        href="#contact"
        onClick={(event) => {
          handleAnchorNavigation(event, '#contact', 'contact')
          onAfterClick?.()
        }}
        className={className}
      >
        {siteConfig.navigation.ctaLabel}
      </a>
    )
  }

  return (
    <>
      <header
        className={`fixed top-0 left-0 right-0 z-50 h-[80px] lg:h-[92px] transition-colors duration-300 ${
          showMidnightHeader
            ? 'bg-[#080F1C]/88 backdrop-blur-md border-b border-[#657D95]/25'
            : showSolidBg
              ? 'bg-ksa-black border-b border-ksa-border'
              : 'bg-transparent border-b border-transparent'
        }`}
      >
        <div className="ksa-container h-full flex items-center justify-between lg:grid lg:grid-cols-[1fr_auto_1fr] lg:items-center gap-4">
          {/* Left: Original KSA Logo */}
          <a
            href="#hero"
            onClick={handleLogoClick}
            aria-label={`${siteConfig.brand.name} — Home`}
            className="justify-self-start inline-flex items-center shrink-0 focus-visible:outline-2 focus-visible:outline-ksa-orange"
          >
            <img
              src={siteConfig.brand.logoHighResSrc}
              srcSet={`${siteConfig.brand.logoSrc} 480w, ${siteConfig.brand.logoHighResSrc} 960w`}
              sizes="(min-width: 1024px) 108px, (min-width: 640px) 97px, 86px"
              alt={siteConfig.brand.logoAlt}
              width={960}
              height={534}
              className="h-12 sm:h-[54px] lg:h-[60px] w-auto object-contain block select-none"
            />
          </a>

          {/* Center: Desktop Navigation */}
          <nav
            aria-label="Primary Navigation"
            className="hidden lg:flex items-center justify-center gap-8 xl:gap-10 justify-self-center"
          >
            {siteConfig.navigation.items.map((item) => {
              const active = isNavItemActive(item.id)

              if (item.hasDropdown) {
                return (
                  <div
                    key={item.id}
                    ref={dropdownRef}
                    className="relative flex items-center"
                    onMouseEnter={() => {
                      clearHoverTimer()
                      if (!servicesOpen) {
                        hoverOpenedAtRef.current = Date.now()
                        setServicesOpen(true)
                      }
                    }}
                    onMouseLeave={() => {
                      clearHoverTimer()
                      hoverTimerRef.current = setTimeout(() => setServicesOpen(false), 140)
                    }}
                  >
                    <button
                      ref={servicesTriggerRef}
                      type="button"
                      aria-haspopup="true"
                      aria-expanded={servicesOpen}
                      aria-controls="desktop-services-menu"
                      onClick={() => {
                        if (servicesOpen && Date.now() - hoverOpenedAtRef.current < 300) {
                          return
                        }
                        setServicesOpen((prev) => !prev)
                      }}
                      onKeyDown={handleDropdownTriggerKeyDown}
                      className={`relative py-2 inline-flex items-center gap-1.5 font-display text-xs uppercase tracking-[0.18em] transition-colors duration-200 cursor-pointer ${
                        active || servicesOpen
                          ? 'text-ksa-ivory'
                          : 'text-ksa-muted hover:text-ksa-ivory'
                      }`}
                    >
                      <span>{item.label}</span>
                      <ChevronDown
                        size={13}
                        strokeWidth={1.75}
                        className={`transition-transform duration-200 ${
                          servicesOpen ? 'rotate-180 text-ksa-orange' : ''
                        }`}
                        aria-hidden="true"
                      />
                      <span
                        aria-hidden="true"
                        className={`absolute left-0 right-0 bottom-0 h-[2px] bg-ksa-orange transition-transform duration-200 origin-left ${
                          active ? 'scale-x-100' : 'scale-x-0'
                        }`}
                      />
                    </button>

                    {/* Desktop Services Dropdown */}
                    <div
                      id="desktop-services-menu"
                      role="menu"
                      aria-label="Services submenu"
                      className={`absolute left-1/2 -translate-x-1/2 top-full pt-3 w-[320px] transition-all duration-200 ${
                        servicesOpen
                          ? 'opacity-100 translate-y-0 pointer-events-auto'
                          : 'opacity-0 -translate-y-1.5 pointer-events-none'
                      }`}
                    >
                      <div
                        className={`border divide-y ${
                          isHomePage && activeSection === 'hero'
                            ? 'bg-[#080F1C]/95 backdrop-blur-md border-[#657D95]/30 divide-[#657D95]/20'
                            : 'bg-ksa-black border-ksa-border divide-ksa-border'
                        }`}
                      >
                        {siteConfig.services.map((service, index) => (
                          <a
                            key={service.slug}
                            ref={(el) => {
                              dropdownItemRefs.current[index] = el
                            }}
                            role="menuitem"
                            tabIndex={servicesOpen ? 0 : -1}
                            href={`#services-${service.slug}`}
                            onKeyDown={(event) => handleDropdownItemKeyDown(event, index)}
                            onClick={(event) =>
                              handleAnchorNavigation(
                                event,
                                `#services-${service.slug}`,
                                'services'
                              )
                            }
                            className="group flex items-baseline gap-3.5 px-5 py-3.5 transition-colors duration-150 hover:bg-ksa-surface focus:bg-ksa-surface focus:outline-none"
                          >
                            <span className="font-display text-[11px] tracking-[0.18em] text-ksa-orange shrink-0">
                              {service.index}
                            </span>
                            <span className="font-display text-xs tracking-[0.08em] uppercase text-ksa-ivory group-hover:text-ksa-orange transition-colors">
                              {service.title}
                            </span>
                          </a>
                        ))}
                      </div>
                    </div>
                  </div>
                )
              }

              return (
                <a
                  key={item.id}
                  href={item.href}
                  onClick={(event) => handleAnchorNavigation(event, item.href, item.id)}
                  className={`relative py-2 font-display text-xs uppercase tracking-[0.18em] transition-colors duration-200 whitespace-nowrap ${
                    active ? 'text-ksa-ivory' : 'text-ksa-muted hover:text-ksa-ivory'
                  }`}
                >
                  {item.label}
                  <span
                    aria-hidden="true"
                    className={`absolute left-0 right-0 bottom-0 h-[2px] bg-ksa-orange transition-transform duration-200 origin-left ${
                      active ? 'scale-x-100' : 'scale-x-0'
                    }`}
                  />
                </a>
              )
            })}
          </nav>

          {/* Right: Desktop CTA & Mobile Hamburger */}
          <div className="justify-self-end flex items-center gap-3">
            <div className="hidden lg:block">{renderCta()}</div>

            <button
              ref={mobileToggleRef}
              type="button"
              aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileOpen}
              aria-controls="mobile-nav-drawer"
              onClick={() => setMobileOpen((prev) => !prev)}
              className="lg:hidden inline-flex items-center justify-center w-10 h-10 border border-ksa-border text-ksa-ivory hover:border-ksa-orange hover:text-ksa-orange transition-colors cursor-pointer"
            >
              {mobileOpen ? (
                <X size={18} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Menu size={18} strokeWidth={1.75} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Navigation Drawer */}
      <div
        id="mobile-nav-drawer"
        aria-hidden={!mobileOpen}
        className={`fixed inset-0 z-40 pt-[80px] bg-ksa-black lg:hidden transition-opacity duration-250 ${
          mobileOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
      >
        <nav
          aria-label="Mobile Navigation"
          className="h-full overflow-y-auto ksa-container py-8 flex flex-col justify-between gap-10 border-t border-ksa-border"
        >
          <ul className="divide-y divide-ksa-border border-b border-ksa-border">
            {siteConfig.navigation.items.map((item) => {
              const active = isNavItemActive(item.id)

              if (item.hasDropdown) {
                return (
                  <li key={item.id} className="py-4">
                    <div className="flex items-center justify-between gap-4">
                      <a
                        href={item.href}
                        tabIndex={mobileOpen ? 0 : -1}
                        onClick={(event) => handleAnchorNavigation(event, item.href, item.id)}
                        className={`font-display text-2xl sm:text-3xl tracking-tight transition-colors ${
                          active ? 'text-ksa-orange' : 'text-ksa-ivory'
                        }`}
                      >
                        {item.label}
                      </a>
                      <button
                        type="button"
                        tabIndex={mobileOpen ? 0 : -1}
                        aria-expanded={mobileServicesOpen}
                        aria-controls="mobile-services-submenu"
                        aria-label="Toggle Services submenu"
                        onClick={() => setMobileServicesOpen((prev) => !prev)}
                        className="w-10 h-10 inline-flex items-center justify-center border border-ksa-border text-ksa-ivory hover:border-ksa-orange cursor-pointer"
                      >
                        <ChevronDown
                          size={18}
                          strokeWidth={1.75}
                          className={`transition-transform duration-200 ${
                            mobileServicesOpen ? 'rotate-180 text-ksa-orange' : ''
                          }`}
                          aria-hidden="true"
                        />
                      </button>
                    </div>

                    <div
                      id="mobile-services-submenu"
                      className={`overflow-hidden transition-all duration-200 ${
                        mobileServicesOpen ? 'max-h-96 pt-4' : 'max-h-0'
                      }`}
                    >
                      <ul className="space-y-2 border-l border-ksa-border pl-4">
                        {siteConfig.services.map((service) => (
                          <li key={service.slug}>
                            <a
                              href={`#services-${service.slug}`}
                              tabIndex={mobileOpen && mobileServicesOpen ? 0 : -1}
                              onClick={(event) =>
                                handleAnchorNavigation(
                                  event,
                                  `#services-${service.slug}`,
                                  'services'
                                )
                              }
                              className="flex items-baseline gap-3 py-1.5 text-sm text-ksa-muted hover:text-ksa-ivory transition-colors"
                            >
                              <span className="font-display text-xs text-ksa-orange">
                                {service.index}
                              </span>
                              <span>{service.title}</span>
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </li>
                )
              }

              return (
                <li key={item.id} className="py-4">
                  <a
                    href={item.href}
                    tabIndex={mobileOpen ? 0 : -1}
                    onClick={(event) => handleAnchorNavigation(event, item.href, item.id)}
                    className={`flex items-center justify-between font-display text-2xl sm:text-3xl tracking-tight transition-colors ${
                      active ? 'text-ksa-orange' : 'text-ksa-ivory hover:text-ksa-orange'
                    }`}
                  >
                    <span>{item.label}</span>
                    {active && (
                      <span
                        aria-hidden="true"
                        className="w-6 h-[2px] bg-ksa-orange inline-block"
                      />
                    )}
                  </a>
                </li>
              )
            })}
          </ul>

          <div className="space-y-5 pb-6">
            <div>{renderCta('ksa-btn-primary w-full', closeAllMenus)}</div>
            <p className="text-xs uppercase tracking-[0.2em] text-ksa-muted font-display">
              {siteConfig.brand.subtitle}
            </p>
          </div>
        </nav>
      </div>
    </>
  )
}
