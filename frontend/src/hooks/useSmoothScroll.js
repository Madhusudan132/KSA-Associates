import { createContext, useContext } from 'react'

export const SmoothScrollContext = createContext({
  getLenis: () => null,
  reducedMotion: false,
  scrollTo: () => {},
  scrollToTop: () => {},
  lockScroll: () => {},
  unlockScroll: () => {},
})

export function useSmoothScroll() {
  return useContext(SmoothScrollContext)
}
