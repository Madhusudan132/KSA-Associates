import { useEffect } from 'react'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { Outlet, useLocation } from 'react-router-dom'
import { useSmoothScroll } from '../../hooks/useSmoothScroll'
import WhatsAppButton from '../common/WhatsAppButton'
import Footer from './Footer'
import Navbar from './Navbar'

export default function PublicLayout() {
  const location = useLocation()
  const { getLenis } = useSmoothScroll()

  // Route-aware scroll restoration & ScrollTrigger cleanup/refresh on path changes
  useEffect(() => {
    if (typeof window === 'undefined') return undefined

    if (!location.hash) {
      const lenis = getLenis()
      if (lenis) {
        lenis.scrollTo(0, { immediate: true })
      } else {
        window.scrollTo({ top: 0, behavior: 'auto' })
      }
    }

    // Coalesce ScrollTrigger refresh on route changes into a single frame
    const rafId = requestAnimationFrame(() => {
      ScrollTrigger.refresh()
    })
    return () => cancelAnimationFrame(rafId)
  }, [getLenis, location.hash, location.pathname])

  return (
    <div className="min-h-screen flex flex-col bg-ksa-black text-ksa-ivory">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[60] focus:bg-ksa-orange focus:text-black focus:px-4 focus:py-2 focus:font-display focus:text-xs focus:uppercase focus:tracking-[0.16em]"
      >
        Skip to content
      </a>
      <Navbar />
      <main id="main-content" className="flex-1">
        <Outlet />
      </main>
      <Footer />
      <WhatsAppButton />
    </div>
  )
}
