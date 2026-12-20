import { createContext, useContext } from 'react'

export const UnsavedChangesContext = createContext(null)

export function useUnsavedChanges() {
  const ctx = useContext(UnsavedChangesContext)
  if (!ctx) {
    throw new Error('useUnsavedChanges must be used inside UnsavedChangesProvider')
  }
  return ctx
}
