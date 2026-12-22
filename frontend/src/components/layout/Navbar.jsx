import { useCallback, useEffect, useRef, useState } from 'react'
import { Menu, X } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router-dom'
import { siteConfig } from '../../config/siteConfig'
import { useSmoothScroll } from '../../hooks/useSmoothScroll'

const SECTION_IDS = ['hero', 'work', 'about', 'services', 'contact']

export default function Navbar() {
  const location = useLocation()
  const navigate = useNavigate()

  const {
    scrollTo,
    scrollToTop,
    lockScroll,
    unlockScroll,
  } = useSmoothScroll()

  const [scrolled, setScrolled] = useState(false)
  const [activeSection, setActiveSection] = useState('hero')
  const [mobileOpen, setMobileOpen] = useState(false)

  const mobileToggleRef = useRef(null)

  const isHomePage = location.pathname === '/'

  // Track page scroll for header background transition.
  useEffect(() => {
    const onScroll = () => {
      const next = window.scrollY > 24
      setScrolled((prev) => (prev === next ? prev : next))
    }

    onScroll()

    window.addEventListener('scroll', onScroll, {
      passive: true,
    })

    return () => {
      window.removeEventListener('scroll', onScroll)
    }
  }, [])

  // Track the active homepage section using cached offsets to avoid scroll-time forced reflow.
  useEffect(() => {
    if (!isHomePage) return undefined

    let cachedOffsets = []
    let cachedViewportH = window.innerHeight

    const measureSectionOffsets = () => {
      cachedViewportH = window.innerHeight
      const scrollY = window.scrollY
      cachedOffsets = SECTION_IDS.map((id) => {
        const el = document.getElementById(id)
        return el ? { id, top: el.getBoundingClientRect().top + scrollY } : null
      }).filter(Boolean)
    }

    const handleActiveByScroll = () => {
      const scrollY = window.scrollY
      if (scrollY < 80) {
        setActiveSection((prev) => (prev === 'hero' ? prev : 'hero'))
        return
      }

      const probe = scrollY + cachedViewportH * 0.35
      let current = 'hero'

      for (let i = 0; i < cachedOffsets.length; i += 1) {
        if (cachedOffsets[i].top <= probe) {
          current = cachedOffsets[i].id
        }
      }

      setActiveSection((prev) => (prev === current ? prev : current))
    }

    let resizeRaf = 0

    measureSectionOffsets()
    handleActiveByScroll()

    let layoutInvalidated = false
    const onScroll = () => {
      if (layoutInvalidated) {
        measureSectionOffsets()
        layoutInvalidated = false
      }
      handleActiveByScroll()
    }

    const markLayoutDirty = () => {
      layoutInvalidated = true
      cancelAnimationFrame(resizeRaf)
      resizeRaf = requestAnimationFrame(() => {
        if (layoutInvalidated) {
          measureSectionOffsets()
          layoutInvalidated = false
          handleActiveByScroll()
        }
      })
    }

    window.addEventListener('scroll', onScroll, {
      passive: true,
    })

    window.addEventListener('resize', markLayoutDirty, {
      passive: true,
    })

    window.addEventListener('orientationchange', markLayoutDirty, {
      passive: true,
    })

    if (document.fonts?.ready) {
      document.fonts.ready.then(markLayoutDirty)
    }

    return () => {
      cancelAnimationFrame(resizeRaf)
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', markLayoutDirty)
      window.removeEventListener('orientationchange', markLayoutDirty)
    }
  }, [isHomePage])

  // Lock background scrolling while mobile navigation is open.
  useEffect(() => {
    if (mobileOpen) {
      lockScroll()
    } else {
      unlockScroll()
    }

    return () => unlockScroll()
  }, [mobileOpen, lockScroll, unlockScroll])

  // Close mobile navigation when switching to desktop.
  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth >= 1024 && mobileOpen) {
        setMobileOpen(false)
      }
    }

    window.addEventListener('resize', onResize)

    return () => {
      window.removeEventListener('resize', onResize)
    }
  }, [mobileOpen])

  // Close mobile navigation using Escape.
  useEffect(() => {
    if (!mobileOpen) return undefined

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setMobileOpen(false)
        mobileToggleRef.current?.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)

    return () => {
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [mobileOpen])

  const closeAllMenus = useCallback(() => {
    setMobileOpen(false)
  }, [])

  // Handle smooth scrolling and navigation from other pages.
  const handleAnchorNavigation = useCallback(
    (event, href, sectionId) => {
      event.preventDefault()

      const wasMobileOpen = mobileOpen

      closeAllMenus()

      if (wasMobileOpen) {
        unlockScroll()
      }

      if (isHomePage) {
        const performScroll = () => {
          if (sectionId === 'hero') {
            scrollToTop()
          } else {
            scrollTo(href)
          }
        }

        if (wasMobileOpen) {
          requestAnimationFrame(performScroll)
        } else {
          performScroll()
        }

        return
      }

      navigate(`/${href}`)
    },
    [
      closeAllMenus,
      isHomePage,
      mobileOpen,
      navigate,
      scrollTo,
      scrollToTop,
      unlockScroll,
    ]
  )

  // Return to the homepage when clicking the logo.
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

  // Determine which navigation item is active.
  const isNavItemActive = (id) => {
    if (!isHomePage) {
      return (
        id === 'work' &&
        (
          location.pathname.startsWith('/projects') ||
          location.pathname.startsWith('/work')
        )
      )
    }

    return activeSection === id
  }

  const whatsAppHref = siteConfig.contact.whatsappHref

  const showMidnightHeader =
    isHomePage &&
    scrolled &&
    !mobileOpen &&
    activeSection === 'hero'

  const showSolidBg =
    scrolled || mobileOpen || !isHomePage

  // Render the WhatsApp CTA or Contact section fallback.
  const renderCta = (
    className = 'ksa-btn-primary',
    onAfterClick
  ) => {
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
              src={siteConfig.brand.logoSrc}
              alt={siteConfig.brand.logoAlt}
              width={480}
              height={267}
              decoding="async"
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

              const href =
                item.id === 'services'
                  ? '#services'
                  : item.href

              return (
                <a
                  key={item.id}
                  href={href}
                  onClick={(event) =>
                    handleAnchorNavigation(
                      event,
                      href,
                      item.id
                    )
                  }
                  className={`relative py-2 font-display text-xs uppercase tracking-[0.18em] transition-colors duration-200 whitespace-nowrap ${
                    active
                      ? 'text-ksa-ivory'
                      : 'text-ksa-muted hover:text-ksa-ivory'
                  }`}
                >
                  {item.label}

                  <span
                    aria-hidden="true"
                    className={`absolute left-0 right-0 bottom-0 h-[2px] bg-ksa-orange transition-transform duration-200 origin-left ${
                      active
                        ? 'scale-x-100'
                        : 'scale-x-0'
                    }`}
                  />
                </a>
              )
            })}
          </nav>

          {/* Right: Desktop CTA and Mobile Hamburger */}
          <div className="justify-self-end flex items-center gap-3">
            <div className="hidden lg:block">
              {renderCta()}
            </div>

            <button
              ref={mobileToggleRef}
              type="button"
              aria-label={
                mobileOpen
                  ? 'Close navigation menu'
                  : 'Open navigation menu'
              }
              aria-expanded={mobileOpen}
              aria-controls="mobile-nav-drawer"
              onClick={() => setMobileOpen((prev) => !prev)}
              className="lg:hidden inline-flex items-center justify-center w-10 h-10 border border-ksa-border text-ksa-ivory hover:border-ksa-orange hover:text-ksa-orange transition-colors cursor-pointer"
            >
              {mobileOpen ? (
                <X
                  size={18}
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              ) : (
                <Menu
                  size={18}
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Navigation Drawer */}
      <div
        id="mobile-nav-drawer"
        aria-hidden={!mobileOpen}
        inert={!mobileOpen}
        className={`fixed inset-0 z-40 pt-[80px] bg-ksa-black lg:hidden transition-opacity duration-250 ${
          mobileOpen
            ? 'opacity-100 pointer-events-auto'
            : 'opacity-0 pointer-events-none'
        }`}
      >
        <nav
          aria-label="Mobile Navigation"
          className="h-full overflow-y-auto ksa-container py-8 flex flex-col justify-between gap-10 border-t border-ksa-border"
        >
          <ul className="divide-y divide-ksa-border border-b border-ksa-border">
            {siteConfig.navigation.items.map((item) => {
              const active = isNavItemActive(item.id)

              const href =
                item.id === 'services'
                  ? '#services'
                  : item.href

              return (
                <li
                  key={item.id}
                  className="py-4"
                >
                  <a
                    href={href}
                    tabIndex={mobileOpen ? 0 : -1}
                    onClick={(event) =>
                      handleAnchorNavigation(
                        event,
                        href,
                        item.id
                      )
                    }
                    className={`flex items-center justify-between font-display text-2xl sm:text-3xl tracking-tight transition-colors ${
                      active
                        ? 'text-ksa-orange'
                        : 'text-ksa-ivory hover:text-ksa-orange'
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

          {/* Mobile CTA */}
          <div className="space-y-5 pb-6">
            <div>
              {renderCta(
                'ksa-btn-primary w-full',
                closeAllMenus
              )}
            </div>

            <p className="text-xs uppercase tracking-[0.2em] text-ksa-muted font-display">
              {siteConfig.brand.subtitle}
            </p>
          </div>
        </nav>
      </div>
    </>
  )
}