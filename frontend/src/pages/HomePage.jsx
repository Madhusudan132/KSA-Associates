import { Suspense, lazy, useEffect, useRef, useState } from 'react'
import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { useLocation } from 'react-router-dom'
import AboutSection from '../components/home/AboutSection'
import ContactSection from '../components/home/ContactSection'
import DesignPhilosophySection from '../components/home/DesignPhilosophySection'
import HeroSection from '../components/home/HeroSection'
import SectorsSection from '../components/home/SectorsSection'
import SelectedWorkSection from '../components/home/SelectedWorkSection'
import ServicesSection from '../components/home/ServicesSection'
import { useReducedMotion } from '../hooks/useReducedMotion'
import { useSmoothScroll } from '../hooks/useSmoothScroll'
import { useDocumentMetadata } from '../lib/seo'

const ArchitectureStaticExhibition = lazy(() =>
  import('../components/three/ArchitectureStaticExhibition')
)

gsap.registerPlugin(ScrollTrigger)

export default function HomePage() {
  useDocumentMetadata({ path: '/' })
  const location = useLocation()
  const { scrollTo } = useSmoothScroll()
  const reducedMotion = useReducedMotion()
  const publicSectionsRef = useRef(null)
  const [showStaticExhibition, setShowStaticExhibition] = useState(false)

  useEffect(() => {
    if (!location.hash) return undefined

    let rafInner = 0
    const rafOuter = requestAnimationFrame(() => {
      rafInner = requestAnimationFrame(() => {
        ScrollTrigger.refresh()
        scrollTo(location.hash)
      })
    })

    return () => {
      cancelAnimationFrame(rafOuter)
      cancelAnimationFrame(rafInner)
    }
  }, [location.hash, scrollTo])

  // Restrained GSAP reveal transitions strictly scoped below the pinned hero exhibition
  useEffect(() => {
    if (reducedMotion || !publicSectionsRef.current) return undefined

    const ctx = gsap.context(() => {
      const revealEls = gsap.utils.toArray('[data-reveal]')
      revealEls.forEach((el) => {
        gsap.from(el, {
          y: 18,
          opacity: 0,
          duration: 0.6,
          ease: 'power3.out',
          clearProps: 'transform,opacity',
          scrollTrigger: {
            trigger: el,
            start: 'top 88%',
            once: true,
          },
        })
      })
    }, publicSectionsRef)

    return () => ctx.revert()
  }, [reducedMotion])

  return (
    <>
      <HeroSection onStaticFallbackChange={setShowStaticExhibition} />

      {showStaticExhibition && (
        <Suspense fallback={null}>
          <ArchitectureStaticExhibition />
        </Suspense>
      )}

      <div ref={publicSectionsRef}>
        <SelectedWorkSection />
        <AboutSection />
        <ServicesSection />
        <SectorsSection />
        <DesignPhilosophySection />
        <ContactSection />
      </div>
    </>
  )
}
