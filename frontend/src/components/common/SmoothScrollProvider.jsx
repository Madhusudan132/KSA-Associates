import { useCallback, useEffect, useMemo, useRef } from 'react'
import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import Lenis from 'lenis'
import { SmoothScrollContext } from '../../hooks/useSmoothScroll'
import { useReducedMotion } from '../../hooks/useReducedMotion'

gsap.registerPlugin(ScrollTrigger)

const getNavbarOffset = () => (typeof window !== 'undefined' && window.innerWidth >= 1024 ? -92 : -80)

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
      const offset = typeof options.offset === 'number' ? options.offset : getNavbarOffset()

      if (typeof target === 'string' && target.startsWith('#')) {
        const el = document.querySelector(target)
        if (!el) return
        if (lenisRef.current && !reducedMotion) {
          lenisRef.current.scrollTo(el, { offset, ...options })
        } else {
          const top = el.getBoundingClientRect().top + window.scrollY + offset
          window.scrollTo({ top: Math.max(0, top), behavior: 'auto' })
        }
        return
      }

      if (lenisRef.current && !reducedMotion) {
        lenisRef.current.scrollTo(target, { offset, ...options })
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
