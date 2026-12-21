import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { ArrowDown } from 'lucide-react'
import { siteConfig } from '../../config/siteConfig'
import { useReducedMotion } from '../../hooks/useReducedMotion'
import { useSmoothScroll } from '../../hooks/useSmoothScroll'
import { evaluateTimeline } from '../../lib/explosionTimeline'
import ArchitectureExperience from '../three/ArchitectureExperience'
import ArchitectureFallback from '../three/ArchitectureFallback'

gsap.registerPlugin(ScrollTrigger)

export default function HeroSection({ onStaticFallbackChange = null }) {
  const heroRef = useRef(null)
  const headerBlockRef = useRef(null)
  const eyebrowRef = useRef(null)
  const headlineRef = useRef(null)
  const subtitleRef = useRef(null)
  const ctaRef = useRef(null)
  const visualSlotRef = useRef(null)
  const scrollHintRef = useRef(null)
  const scrollLineRef = useRef(null)

  const scrollStateRef = useRef({ progress: 0, slotRect: null })
  const invalidateRef = useRef(null)
  const [liveWebGLActive, setLiveWebGLActive] = useState(false)
  const [isWebGLCapable, setIsWebGLCapable] = useState(true)

  const reducedMotion = useReducedMotion()
  const { scrollTo } = useSmoothScroll()

  const measureSlotRect = useCallback(() => {
    const heroEl = heroRef.current
    const slotEl = visualSlotRef.current
    if (!heroEl || !slotEl) return null
    const heroRect = heroEl.getBoundingClientRect()
    const slotRect = slotEl.getBoundingClientRect()
    const nextRect = {
      left: slotRect.left - heroRect.left,
      top: slotRect.top - heroRect.top,
      width: slotRect.width,
      height: slotRect.height,
    }
    const prev = scrollStateRef.current.slotRect
    const changed =
      !prev ||
      Math.abs(prev.left - nextRect.left) > 0.5 ||
      Math.abs(prev.top - nextRect.top) > 0.5 ||
      Math.abs(prev.width - nextRect.width) > 0.5 ||
      Math.abs(prev.height - nextRect.height) > 0.5

    scrollStateRef.current.slotRect = nextRect
    return { rect: nextRect, changed }
  }, [])

  const applyHeroOverlayOpacity = useCallback((progress) => {
    const { heroFade } = evaluateTimeline(progress)
    const headerEl = headerBlockRef.current
    const scrollEl = scrollHintRef.current
    if (headerEl) {
      headerEl.style.opacity = String(1 - heroFade)
      headerEl.style.transform = `translate3d(0, ${(-32 * heroFade).toFixed(1)}px, 0)`
      headerEl.style.pointerEvents = heroFade > 0.75 ? 'none' : 'auto'
    }
    if (scrollEl) {
      const hintOpacity = Math.max(0, 1 - heroFade * 1.6)
      scrollEl.style.opacity = String(hintOpacity)
      scrollEl.style.pointerEvents = hintOpacity < 0.2 ? 'none' : 'auto'
    }
  }, [])

  // Initial GSAP hero entrance animation
  useEffect(() => {
    if (reducedMotion || !heroRef.current) return undefined

    const ctx = gsap.context(() => {
      const tl = gsap.timeline({ defaults: { ease: 'power3.out' } })

      tl.from(eyebrowRef.current, { y: 14, opacity: 0, duration: 0.45 }, 0.05)
        .from(headlineRef.current, { y: 22, opacity: 0, duration: 0.6 }, 0.18)
        .from(subtitleRef.current, { y: 16, opacity: 0, duration: 0.48 }, 0.34)
        .from(ctaRef.current, { y: 14, opacity: 0, duration: 0.44 }, 0.48)
        .from(scrollHintRef.current, { y: 10, opacity: 0, duration: 0.42 }, 0.72)

      if (scrollLineRef.current) {
        gsap.fromTo(
          scrollLineRef.current,
          { scaleY: 0.35, transformOrigin: 'top center', opacity: 0.45 },
          {
            scaleY: 1,
            opacity: 1,
            duration: 1.4,
            repeat: -1,
            yoyo: true,
            ease: 'sine.inOut',
            delay: 1.35,
          }
        )
      }
    }, heroRef)

    return () => ctx.revert()
  }, [reducedMotion])

  // Measure slot bounds & refresh ScrollTrigger cleanly on resize/orientation/font load
  useEffect(() => {
    if (typeof window === 'undefined') return undefined

    measureSlotRect()
    let rafId = 0

    const handleResize = () => {
      cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        const result = measureSlotRect()
        if (result?.changed) {
          invalidateRef.current?.()
          ScrollTrigger.refresh()
        }
      })
    }

    const ro =
      typeof ResizeObserver !== 'undefined' && heroRef.current
        ? new ResizeObserver(handleResize)
        : null
    if (ro && heroRef.current) {
      ro.observe(heroRef.current)
    }
    window.addEventListener('resize', handleResize, { passive: true })
    window.addEventListener('orientationchange', handleResize, { passive: true })

    if (document.fonts?.ready) {
      document.fonts.ready.then(() => {
        const result = measureSlotRect()
        if (result?.changed) {
          invalidateRef.current?.()
          ScrollTrigger.refresh()
        }
      })
    }

    return () => {
      cancelAnimationFrame(rafId)
      ro?.disconnect()
      window.removeEventListener('resize', handleResize)
      window.removeEventListener('orientationchange', handleResize)
    }
  }, [measureSlotRect])

  // Scrubbed ScrollTrigger pinning (useLayoutEffect ensures ctx.revert unwraps pin-spacer before React removes DOM nodes)
  useLayoutEffect(() => {
    if (reducedMotion || !isWebGLCapable || !heroRef.current) {
      scrollStateRef.current.progress = 0
      applyHeroOverlayOpacity(0)
      return undefined
    }

    const stateObj = scrollStateRef.current
    const ctx = gsap.context(() => {
      ScrollTrigger.create({
        trigger: heroRef.current,
        start: 'top top',
        end: () => {
          const isMobile = typeof window !== 'undefined' && window.innerWidth < 768
          const vh = typeof window !== 'undefined' ? window.innerHeight : 900
          const factor = isMobile ? 2.15 : 3.0
          return `+=${Math.round(vh * factor)}`
        },
        pin: true,
        pinSpacing: true,
        scrub: 0.45,
        anticipatePin: 1,
        invalidateOnRefresh: true,
        onUpdate: (self) => {
          stateObj.progress = self.progress
          applyHeroOverlayOpacity(self.progress)
          invalidateRef.current?.()
        },
        onRefresh: (self) => {
          measureSlotRect()
          stateObj.progress = self.progress
          applyHeroOverlayOpacity(self.progress)
          invalidateRef.current?.()
        },
      })
    }, heroRef)

    return () => {
      ctx.revert()
      stateObj.progress = 0
      applyHeroOverlayOpacity(0)
    }
  }, [applyHeroOverlayOpacity, isWebGLCapable, measureSlotRect, reducedMotion])

  const handleCapabilityChange = useCallback(
    ({ shouldUseWebGL, hasFirstFrame }) => {
      setIsWebGLCapable(shouldUseWebGL)
      setLiveWebGLActive(shouldUseWebGL && hasFirstFrame)
      if (typeof onStaticFallbackChange === 'function') {
        onStaticFallbackChange(!shouldUseWebGL)
      }
    },
    [onStaticFallbackChange]
  )

  const handleModelReady = useCallback(() => {
    measureSlotRect()
    invalidateRef.current?.()
  }, [measureSlotRect])

  const handleExploreClick = (event) => {
    event.preventDefault()
    scrollTo('#work')
  }

  const handleScrollHintClick = (event) => {
    event.preventDefault()
    scrollTo('#work')
  }

  const isPinnedExhibition = isWebGLCapable && !reducedMotion

  return (
    <div className="relative">
      <section
        id="hero"
        ref={heroRef}
      aria-label="Koushal Suthar & Associates Hero"
      className={`relative ksa-hero-midnight pt-[96px] [@media(max-height:600px)]:pt-[86px] lg:pt-[104px] [@media(orientation:landscape)_and_(max-height:790px)]:pt-[88px] pb-5 sm:pb-6 [@media(max-height:600px)]:pb-3 [@media(orientation:landscape)_and_(max-height:790px)]:pb-3 [@media(min-width:768px)_and_(orientation:portrait)]:pb-9 ${
        isPinnedExhibition
          ? 'min-h-[100svh] md:h-[100svh]'
          : '[@media(min-width:768px)_and_(orientation:landscape)]:min-h-[100svh]'
      } flex flex-col justify-between overflow-x-clip`}
    >
      {/* Subtle transition into pure black Selected Work section (sits above section gradient, below canvas & UI) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-16 sm:h-20 z-0"
        style={{
          background: 'linear-gradient(to bottom, rgba(8, 15, 28, 0) 0%, #000000 100%)',
        }}
      />

      {/* Full-stage continuous WebGL exhibition canvas + annotations */}
      <div className="absolute inset-0 z-[1] pointer-events-none">
        <ArchitectureExperience
          variant="assembled"
          scrollStateRef={scrollStateRef}
          invalidateRef={invalidateRef}
          stageProgressRef={heroRef}
          onCapabilityChange={handleCapabilityChange}
          onModelReady={handleModelReady}
        />
      </div>

      {/* Centered Editorial Header + Flow Visual Slot */}
      <div className="ksa-container relative z-10 flex-1 flex flex-col items-center justify-center text-center pointer-events-none">
        <div
          ref={headerBlockRef}
          className="max-w-5xl mx-auto flex flex-col items-center pointer-events-auto"
        >
          <p
            ref={eyebrowRef}
            className="font-display text-[11px] sm:text-xs font-medium uppercase tracking-[0.24em] sm:tracking-[0.28em] text-ksa-orange"
          >
            {siteConfig.brand.name}
          </p>

          <h1
            ref={headlineRef}
            className="mt-3 sm:mt-3.5 [@media(orientation:landscape)_and_(max-height:790px)]:mt-2 [@media(max-height:600px)]:mt-2 font-display text-[clamp(2rem,4.35vw,4.2rem)] font-medium tracking-[-0.03em] leading-[1.04] text-ksa-ivory max-w-[16ch] sm:max-w-none"
          >
            {siteConfig.brand.headline}
          </h1>

          <p
            ref={subtitleRef}
            className="mt-2.5 sm:mt-3.5 [@media(orientation:landscape)_and_(max-height:790px)]:mt-2 [@media(max-height:600px)]:mt-2 font-sans text-xs sm:text-sm md:text-[15px] tracking-[0.18em] sm:tracking-[0.22em] uppercase text-ksa-ivory/75"
          >
            {siteConfig.brand.subtitle}
          </p>

          <div
            ref={ctaRef}
            className="mt-4 sm:mt-5 [@media(orientation:landscape)_and_(max-height:790px)]:mt-3 [@media(max-height:600px)]:mt-3"
          >
            <a href="#work" onClick={handleExploreClick} className="ksa-btn-primary">
              <span>{siteConfig.brand.primaryCta}</span>
            </a>
          </div>
        </div>

        {/* Exact hero visual slot (holds static fallback until first WebGL frame paints) */}
        <div
          ref={visualSlotRef}
          className="mt-4 sm:mt-5 [@media(orientation:landscape)_and_(max-height:790px)]:mt-2.5 [@media(min-width:768px)_and_(orientation:portrait)]:mt-7 w-full aspect-[1.92/1] max-w-[min(100%,calc(42svh*1.92))] [@media(max-height:600px)]:max-w-[min(100%,calc(36svh*1.92))] sm:max-w-[min(100%,calc(48svh*1.92))] [@media(min-width:768px)_and_(orientation:portrait)]:max-w-[min(92vw,860px)] lg:max-w-[min(1240px,calc(53svh*1.92))] [@media(orientation:landscape)_and_(max-height:790px)]:lg:max-w-[min(92vw,calc(42svh*1.92))] [@media(orientation:landscape)_and_(max-height:790px)]:max-w-[min(92vw,calc(42svh*1.92))] mx-auto flex items-center justify-center relative"
        >
          <div
            aria-hidden={liveWebGLActive}
            className={`w-full h-full transition-opacity duration-500 ease-out ${
              liveWebGLActive ? 'opacity-0 pointer-events-none' : 'opacity-100'
            }`}
          >
            <ArchitectureFallback variant="assembled" />
          </div>
        </div>
      </div>

      {/* Minimal Scroll Indicator */}
      <div
        ref={scrollHintRef}
        className="ksa-container relative z-10 pt-3 sm:pt-4 [@media(orientation:landscape)_and_(max-height:790px)]:pt-2 [@media(max-height:600px)]:pt-2 [@media(min-width:768px)_and_(orientation:portrait)]:pt-6 flex justify-center"
      >
        <a
          href="#work"
          onClick={handleScrollHintClick}
          aria-label="Scroll down to explore work"
          className="group inline-flex flex-col items-center gap-2 text-ksa-ivory/80 hover:text-ksa-ivory transition-colors"
        >
          <span className="font-display text-[10px] uppercase tracking-[0.28em]">Scroll</span>
          <span className="relative flex flex-col items-center">
            <span
              ref={scrollLineRef}
              aria-hidden="true"
              className="w-px h-6 [@media(orientation:landscape)_and_(max-height:790px)]:h-4 [@media(max-height:600px)]:h-4 bg-ksa-orange block"
            />
            <ArrowDown
              size={12}
              strokeWidth={1.5}
              aria-hidden="true"
              className="text-ksa-orange -mt-0.5"
            />
          </span>
        </a>
      </div>
    </section>
    </div>
  )
}
