import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { UNSAFE_NavigationContext } from 'react-router-dom'
import { useAuth } from '../../hooks/useAuth'
import { UnsavedChangesContext, useUnsavedChanges } from '../../hooks/useUnsavedChanges'

function resolveTargetHref(to) {
  if (typeof to === 'string') return to
  if (to && typeof to === 'object') {
    const pathname = typeof to.pathname === 'string' ? to.pathname : ''
    const search = typeof to.search === 'string' ? to.search : ''
    const hash = typeof to.hash === 'string' ? to.hash : ''
    return `${pathname}${search}${hash}`
  }
  return ''
}

function UnsavedNavigationDialog({ isOpen, variant, onKeepEditing, onDiscard }) {
  const keepEditingRef = useRef(null)
  const previousFocusRef = useRef(null)

  useEffect(() => {
    if (!isOpen) return undefined

    previousFocusRef.current = document.activeElement
    const rafId = requestAnimationFrame(() => keepEditingRef.current?.focus())

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onKeepEditing()
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => {
      cancelAnimationFrame(rafId)
      document.removeEventListener('keydown', onKeyDown)
      if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
        previousFocusRef.current.focus()
      }
    }
  }, [isOpen, onKeepEditing])

  if (!isOpen) return null

  const isSignOut = variant === 'signout'

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onKeepEditing()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="unsaved-nav-title"
        aria-describedby="unsaved-nav-desc"
        className="w-full max-w-md border border-ksa-border bg-ksa-surface p-6 sm:p-7 space-y-5"
      >
        <div className="space-y-2 border-b border-ksa-border pb-4">
          <p className="ksa-eyebrow">Unsaved Changes</p>
          <h2 id="unsaved-nav-title" className="font-display text-xl text-ksa-ivory">
            {isSignOut ? 'Sign out with unsaved changes?' : 'Leave without saving?'}
          </h2>
          <p id="unsaved-nav-desc" className="text-sm text-ksa-muted leading-relaxed">
            {isSignOut
              ? 'You have unsaved project edits. Signing out now will discard those changes and end your administrator session.'
              : 'You have unsaved project edits. Navigating away now will discard those changes.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-3">
          <button
            ref={keepEditingRef}
            type="button"
            onClick={onKeepEditing}
            className="ksa-btn-outline cursor-pointer"
          >
            Continue Editing
          </button>
          <button type="button" onClick={onDiscard} className="ksa-btn-primary cursor-pointer">
            {isSignOut ? 'Discard & Sign Out' : 'Discard Changes'}
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * Must mount as a sibling BEFORE `<BrowserRouter>` inside `UnsavedChangesProvider`
 * so its `popstate` listener registers ahead of React Router's `history.listen`.
 */
export function UnsavedPopStateGuard() {
  const { handlePopStateBeforeRouter } = useUnsavedChanges()

  useLayoutEffect(() => {
    if (typeof window === 'undefined') return undefined

    window.addEventListener('popstate', handlePopStateBeforeRouter, { capture: true })
    return () =>
      window.removeEventListener('popstate', handlePopStateBeforeRouter, { capture: true })
  }, [handlePopStateBeforeRouter])

  return null
}

/**
 * Wraps `<AdminLayout />` inside `<BrowserRouter>` to intercept `<Link>`, `<NavLink>`,
 * and programmatic `navigate()` calls without mutating React context objects.
 */
export function AdminNavigationGuard({ children }) {
  const navigationContext = useContext(UNSAFE_NavigationContext)
  const { interceptNavigatorCall } = useUnsavedChanges()

  const guardedNavigationContext = useMemo(() => {
    const baseNav = navigationContext?.navigator
    if (!baseNav || typeof baseNav.push !== 'function' || typeof baseNav.replace !== 'function') {
      return navigationContext
    }

    return {
      ...navigationContext,
      navigator: {
        ...baseNav,
        createHref: baseNav.createHref ? baseNav.createHref.bind(baseNav) : undefined,
        createURL: baseNav.createURL ? baseNav.createURL.bind(baseNav) : undefined,
        encodeLocation: baseNav.encodeLocation ? baseNav.encodeLocation.bind(baseNav) : undefined,
        go: baseNav.go ? baseNav.go.bind(baseNav) : undefined,
        push: (to, state, opts) =>
          interceptNavigatorCall((...args) => baseNav.push(...args), to, state, opts),
        replace: (to, state, opts) =>
          interceptNavigatorCall((...args) => baseNav.replace(...args), to, state, opts),
      },
    }
  }, [interceptNavigatorCall, navigationContext])

  return (
    <UNSAFE_NavigationContext.Provider value={guardedNavigationContext}>
      {children}
    </UNSAFE_NavigationContext.Provider>
  )
}

export function UnsavedChangesProvider({ children }) {
  const { isAuthorized } = useAuth()

  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false)
  const [dialogState, setDialogState] = useState({ isOpen: false, variant: 'navigate' })

  const isDirtyRef = useRef(false)
  const bypassGuardRef = useRef(false)
  const dirtyIdxRef = useRef(null)
  const skipPopCountRef = useRef(0)
  const pendingActionRef = useRef(null)
  const isAuthorizedRef = useRef(isAuthorized)

  useEffect(() => {
    isAuthorizedRef.current = isAuthorized
    if (!isAuthorized) {
      isDirtyRef.current = false
      dirtyIdxRef.current = null
      pendingActionRef.current = null
    }
  }, [isAuthorized])

  const setFormDirty = useCallback((dirty) => {
    const nextDirty = Boolean(dirty)
    isDirtyRef.current = nextDirty
    setHasUnsavedChanges(nextDirty)

    if (nextDirty && typeof window !== 'undefined') {
      const idx = window.history.state?.idx
      dirtyIdxRef.current = typeof idx === 'number' ? idx : 0
    } else {
      dirtyIdxRef.current = null
    }
  }, [])

  const clearDirtyState = useCallback(() => {
    isDirtyRef.current = false
    dirtyIdxRef.current = null
    setHasUnsavedChanges(false)
  }, [])

  const runAllowedNavigation = useCallback(
    (actionFn) => {
      bypassGuardRef.current = true
      clearDirtyState()
      try {
        return actionFn?.()
      } finally {
        bypassGuardRef.current = false
      }
    },
    [clearDirtyState]
  )

  const guardAction = useCallback(
    (actionFn, { variant = 'navigate' } = {}) => {
      if (!isDirtyRef.current || bypassGuardRef.current || !isAuthorizedRef.current) {
        return actionFn?.()
      }
      pendingActionRef.current = () => runAllowedNavigation(actionFn)
      setDialogState({ isOpen: true, variant })
      return undefined
    },
    [runAllowedNavigation]
  )

  const interceptNavigatorCall = useCallback(
    (invokeOriginal, to, state, opts) => {
      if (!isDirtyRef.current || bypassGuardRef.current || !isAuthorizedRef.current) {
        return invokeOriginal(to, state, opts)
      }

      if (typeof window !== 'undefined') {
        const currentHref = `${window.location.pathname}${window.location.search}${window.location.hash}`
        const targetHref = resolveTargetHref(to)
        if (targetHref && targetHref === currentHref) {
          return invokeOriginal(to, state, opts)
        }
      }

      pendingActionRef.current = () =>
        runAllowedNavigation(() => invokeOriginal(to, state, opts))
      setDialogState({ isOpen: true, variant: 'navigate' })
      return undefined
    },
    [runAllowedNavigation]
  )

  const handlePopStateBeforeRouter = useCallback(
    (event) => {
      if (skipPopCountRef.current > 0) {
        skipPopCountRef.current -= 1
        event.stopImmediatePropagation()
        return
      }

      if (!isDirtyRef.current || bypassGuardRef.current || !isAuthorizedRef.current) {
        return
      }

      event.stopImmediatePropagation()

      const nextIdx = window.history.state?.idx
      const currentIdx = dirtyIdxRef.current
      const restoreDelta =
        typeof nextIdx === 'number' && typeof currentIdx === 'number' && currentIdx !== nextIdx
          ? currentIdx - nextIdx
          : 1

      if (restoreDelta !== 0) {
        skipPopCountRef.current += 1
        window.history.go(restoreDelta)
      }

      pendingActionRef.current = () =>
        runAllowedNavigation(() => {
          window.history.go(-restoreDelta)
        })
      setDialogState({ isOpen: true, variant: 'navigate' })
    },
    [runAllowedNavigation]
  )

  const handleKeepEditing = useCallback(() => {
    pendingActionRef.current = null
    setDialogState({ isOpen: false, variant: 'navigate' })
  }, [])

  const handleConfirmDiscard = useCallback(() => {
    const action = pendingActionRef.current
    pendingActionRef.current = null
    setDialogState({ isOpen: false, variant: 'navigate' })
    action?.()
  }, [])

  useEffect(() => {
    if (!hasUnsavedChanges || typeof window === 'undefined') return undefined

    const handleBeforeUnload = (event) => {
      if (!isDirtyRef.current || bypassGuardRef.current) return
      event.preventDefault()
      event.returnValue = ''
    }

    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [hasUnsavedChanges])

  const effectiveDirty = isAuthorized && hasUnsavedChanges
  const effectiveDialogOpen = isAuthorized && dialogState.isOpen

  const value = useMemo(
    () => ({
      hasUnsavedChanges: effectiveDirty,
      setFormDirty,
      clearDirtyState,
      runAllowedNavigation,
      guardAction,
      interceptNavigatorCall,
      handlePopStateBeforeRouter,
    }),
    [
      clearDirtyState,
      effectiveDirty,
      guardAction,
      handlePopStateBeforeRouter,
      interceptNavigatorCall,
      runAllowedNavigation,
      setFormDirty,
    ]
  )

  return (
    <UnsavedChangesContext.Provider value={value}>
      {children}
      <UnsavedNavigationDialog
        isOpen={effectiveDialogOpen}
        variant={dialogState.variant}
        onKeepEditing={handleKeepEditing}
        onDiscard={handleConfirmDiscard}
      />
    </UnsavedChangesContext.Provider>
  )
}
