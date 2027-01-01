import { useCallback, useEffect, useRef } from 'react'

import { resetLockTimer } from '@/lib/unlock'

const DEBOUNCE_MS = 60000 // 60 seconds

// The reset reads the session and writes it back. When the interaction is a
// click on "Logout", doing that right away would restore the deleted session.
const SETTLE_MS = 1000

/**
 * Hook that resets the auto-lock timer on user interaction
 * Debounced to avoid excessive storage writes
 */
export function useLockTimerReset() {
  const lastResetRef = useRef(0)
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined)

  const handleInteraction = useCallback(() => {
    const now = Date.now()
    if (now - lastResetRef.current > DEBOUNCE_MS) {
      lastResetRef.current = now
      timerRef.current = setTimeout(resetLockTimer, SETTLE_MS)
    }
  }, [])

  useEffect(() => {
    document.addEventListener('click', handleInteraction)
    document.addEventListener('keydown', handleInteraction)
    return () => {
      document.removeEventListener('click', handleInteraction)
      document.removeEventListener('keydown', handleInteraction)
      clearTimeout(timerRef.current)
    }
  }, [handleInteraction])
}
