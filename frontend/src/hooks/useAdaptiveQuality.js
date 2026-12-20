import { useCallback, useEffect, useMemo, useState } from 'react'

function getDeviceProfile() {
  if (typeof window === 'undefined') {
    return { width: 1440, dpr: 1, isMobile: false, isTablet: false, lowSpec: false }
  }
  const width = window.innerWidth
  const isMobile = width < 768
  const isTablet = width >= 768 && width < 1024
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4
  const memory = typeof navigator !== 'undefined' ? navigator.deviceMemory || 4 : 4
  const lowSpec = cores <= 2 || memory <= 2
  const rawDpr = window.devicePixelRatio || 1
  return { width, rawDpr, isMobile, isTablet, lowSpec }
}

export function useAdaptiveQuality(containerRef) {
  const [profile, setProfile] = useState(() => getDeviceProfile())
  const [isVisible, setIsVisible] = useState(true)
  const [isTabActive, setIsTabActive] = useState(() =>
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'
  )
  const [downgraded, setDowngraded] = useState(false)

  useEffect(() => {
    if (typeof window === 'undefined') return undefined

    let rafId = 0
    const onResize = () => {
      cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        setProfile(getDeviceProfile())
      })
    }

    const onVisibility = () => {
      setIsTabActive(document.visibilityState !== 'hidden')
    }

    window.addEventListener('resize', onResize, { passive: true })
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      cancelAnimationFrame(rafId)
      window.removeEventListener('resize', onResize)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  useEffect(() => {
    const el = containerRef?.current
    if (!el || typeof IntersectionObserver === 'undefined') return undefined

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0]
        if (entry) {
          setIsVisible(entry.isIntersecting)
        }
      },
      { rootMargin: '120px 0px' }
    )

    observer.observe(el)
    return () => observer.disconnect()
  }, [containerRef])

  const downgradeQuality = useCallback(() => {
    setDowngraded(true)
  }, [])

  return useMemo(() => {
    const { isMobile, isTablet, lowSpec, rawDpr = 1, width } = profile
    let tier = 'high'
    if (downgraded || lowSpec || isMobile) {
      tier = isMobile && lowSpec ? 'low' : isMobile || lowSpec || downgraded ? 'medium' : 'high'
    } else if (isTablet) {
      tier = 'medium'
    }

    const maxDpr = tier === 'high' ? 1.5 : tier === 'medium' ? 1.25 : 1
    const dpr = Math.min(rawDpr, maxDpr)

    return {
      tier,
      dpr,
      isMobile,
      isTablet,
      viewportWidth: width,
      antialias: tier !== 'low',
      enableEnvironment: true,
      envResolution: tier === 'high' ? 256 : 128,
      simplifiedLighting: tier !== 'high',
      shouldRender: isVisible && isTabActive,
      downgradeQuality,
    }
  }, [profile, downgraded, isVisible, isTabActive, downgradeQuality])
}
