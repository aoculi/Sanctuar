import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'

import { fetchServerRoot } from '@/api/auth-api'
import { getIsReachable, subscribeToConnection } from '@/lib/connection'

/** Whether the server answers, and a way to ask again */
export function useConnection() {
  const isReachable = useSyncExternalStore(
    subscribeToConnection,
    getIsReachable
  )
  const [isChecking, setIsChecking] = useState(false)

  const check = useCallback(async () => {
    setIsChecking(true)
    // The API client notes whether there was an answer, whatever it is
    await fetchServerRoot().catch(() => {})
    setIsChecking(false)
  }, [])

  useEffect(() => {
    if (!navigator.onLine) void check()
    const checkAgain = () => {
      if (!document.hidden && !getIsReachable()) void check()
    }
    window.addEventListener('offline', check)
    window.addEventListener('online', checkAgain)
    document.addEventListener('visibilitychange', checkAgain)
    return () => {
      window.removeEventListener('offline', check)
      window.removeEventListener('online', checkAgain)
      document.removeEventListener('visibilitychange', checkAgain)
    }
  }, [check])

  return { isReachable, isChecking, check }
}
