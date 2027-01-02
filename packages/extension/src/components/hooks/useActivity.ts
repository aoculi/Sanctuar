import { useEffect } from 'react'

import { recordActivity } from '@/lib/idleLock'

const MIN_INTERVAL_MS = 15 * 1000

const EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const

/** Keeps the vault from locking while the user does something on this page */
export function useActivity() {
  useEffect(() => {
    let last = 0
    const record = () => {
      last = Date.now()
      recordActivity().catch((error) => {
        console.warn('Failed to record the activity:', error)
      })
    }
    const handleActivity = () => {
      // abs: the clock may have been set back
      if (Math.abs(Date.now() - last) >= MIN_INTERVAL_MS) record()
    }
    const handleVisibility = () => {
      if (!document.hidden) record()
    }

    // Before the page itself, which may stop the event
    const options = { capture: true, passive: true }
    for (const name of EVENTS) {
      document.addEventListener(name, handleActivity, options)
    }
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      for (const name of EVENTS) {
        document.removeEventListener(name, handleActivity, options)
      }
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [])
}
