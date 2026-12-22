import { useCallback, useEffect, useMemo, useRef } from 'react'
import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import Lenis from 'lenis'
import { SmoothScrollContext } from '../../hooks/useSmoothScroll'
import { useReducedMotion } from '../../hooks/useReducedMotion'

gsap.registerPlugin(ScrollTrigger)

const getNavbarBottom = () => {
  if (typeof document !== 'undefined') {
    const header = document.querySelector('header')
    if (header) {
      const bottom = header.getBoundingClientRect().bottom
      if (bottom > 0) return bottom
    }
  }
  return typeof window !== 'undefined' && window.innerWidth >= 1024 ? 92 : 80
}

const getDesiredContentGap = () => {
  if (typeof window === 'undefined') return 52
  if (window.innerWidth >= 1024) return 52 // Desktop target: 48–56px below fixed navbar
  if (window.innerWidth >= 640) return 40  // Tablet target: ~40px below fixed navbar
  return 28                                // Mobile target: 24–32px below fixed navbar
}

/**
 * Returns the layout-space document Y coordinate of an element, unaffected by
 * in-flight CSS transforms such as GSAP `data-reveal` translateY(18px).
 */
const getDocumentTop = (el) => {
  let top = 0
  let current = el
  while (current) {
    top += current.offsetTop
    current = current.offsetParent
  }
  return top
}

const resolveContentElement = (sectionEl) => {
  if (!sectionEl) return null
  const heading = sectionEl.querySelector('.ksa-eyebrow, h1, h2, h3')
  if (heading) return heading
  const container = sectionEl.querySelector('.ksa-container')
  if (container) return container
  return sectionEl
}

/**
 * Computes an explicit numeric scrollY destination so Lenis does NOT double-apply
 * CSS `scroll-margin-top` on top of `offset`.
 * Formula: targetScrollY = contentTop - navbarBottom - desiredGap
 */
const getTargetScrollY = (sectionEl) => {
  if (!sectionEl || typeof window === 'undefined') return 0
  const navbarBottom = getNavbarBottom()
  const desiredGap = getDesiredContentGap()
  const contentEl = resolveContentElement(sectionEl)
  const contentTop = getDocumentTop(contentEl)
  const rawTarget = contentTop - navbarBottom - desiredGap
  const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
  return Math.max(0, Math.min(Math.round(rawTarget), maxScroll))
}

const isTouchOnlyMobile = () => {
  if (typeof window === 'undefined') return false
  const coarsePointer = window.matchMedia?.('(pointer: coarse)').matches ?? false
  return coarsePointer && window.innerWidth < 768
}

export function SmoothScrollProvider({ children }) {
  const reducedMotion = useReducedMotion()
  const lenisRef = useRef(null)

  useEffect(() => {
    if (typeof window === 'undefined') return undefined

    if (reducedMotion || isTouchOnlyMobile()) {
      lenisRef.current = null
      return undefined
    }

    const lenis = new Lenis({
      duration: 1.15,
      easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
      smoothWheel: true,
      syncTouch: false,
      touchMultiplier: 1,
    })

    lenisRef.current = lenis

    const onLenisScroll = () => {
      ScrollTrigger.update()
    }

    const onTick = (time) => {
      lenis.raf(time * 1000)
    }

    lenis.on('scroll', onLenisScroll)
    gsap.ticker.add(onTick)
    gsap.ticker.lagSmoothing(0)

    return () => {
      gsap.ticker.remove(onTick)
      lenis.off('scroll', onLenisScroll)
      lenis.destroy()
      lenisRef.current = null
    }
  }, [reducedMotion])

  const getLenis = useCallback(() => lenisRef.current, [])

  const scrollTo = useCallback(
    (target, options = {}) => {
      if (typeof window === 'undefined') return
      if (typeof target === 'string' && target.startsWith('#')) {
        const el = document.querySelector(target)
        if (!el) return
        const targetScrollY =
          typeof options.offset === 'number'
            ? Math.max(0, Math.round(getDocumentTop(el) + options.offset))
            : getTargetScrollY(el)
        if (lenisRef.current && !reducedMotion) {
          // Pass a numeric destination so Lenis 1.3.x does not subtract CSS scroll-margin-top.
          lenisRef.current.scrollTo(targetScrollY, { ...options, offset: 0 })
        } else {
          window.scrollTo({ top: targetScrollY, behavior: 'auto' })
        }
        return
      }

      if (target instanceof Element) {
        const targetScrollY =
          typeof options.offset === 'number'
            ? Math.max(0, Math.round(getDocumentTop(target) + options.offset))
            : getTargetScrollY(target)
        if (lenisRef.current && !reducedMotion) {
          lenisRef.current.scrollTo(targetScrollY, { ...options, offset: 0 })
        } else {
          window.scrollTo({ top: targetScrollY, behavior: 'auto' })
        }
        return
      }

      if (lenisRef.current && !reducedMotion) {
        lenisRef.current.scrollTo(target, { ...options, offset: options.offset ?? 0 })
      } else if (typeof target === 'number') {
        window.scrollTo({ top: Math.max(0, target), behavior: 'auto' })
      }
    },
    [reducedMotion]
  )

  const scrollToTop = useCallback(() => {
    if (typeof window === 'undefined') return
    if (lenisRef.current && !reducedMotion) {
      lenisRef.current.scrollTo(0)
    } else {
      window.scrollTo({ top: 0, behavior: 'auto' })
    }
  }, [reducedMotion])

  const lockScroll = useCallback(() => {
    if (typeof document === 'undefined') return
    document.documentElement.style.overflow = 'hidden'
    document.body.style.overflow = 'hidden'
    lenisRef.current?.stop()
  }, [])

  const unlockScroll = useCallback(() => {
    if (typeof document === 'undefined') return
    document.documentElement.style.overflow = ''
    document.body.style.overflow = ''
    lenisRef.current?.start()
  }, [])

  const value = useMemo(
    () => ({
      getLenis,
      reducedMotion,
      scrollTo,
      scrollToTop,
      lockScroll,
      unlockScroll,
    }),
    [getLenis, reducedMotion, scrollTo, scrollToTop, lockScroll, unlockScroll]
  )

  return <SmoothScrollContext.Provider value={value}>{children}</SmoothScrollContext.Provider>
}
