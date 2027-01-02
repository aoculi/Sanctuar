import { Loader2 } from 'lucide-react'
import { useEffect, useState } from 'react'

import { useManifest } from '@/components/hooks/providers/useManifestProvider'

import styles from './styles.module.css'

/** Most saves are done before this, and need no sign */
const SHOW_AFTER_MS = 600
const SLOW_AFTER_MS = 10_000

/** Says that a save is on its way, if it takes a moment */
export default function SaveStatus() {
  const { isSaving } = useManifest()
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    if (!isSaving) return
    const timers = [
      setTimeout(() => setMessage('Saving…'), SHOW_AFTER_MS),
      setTimeout(
        () =>
          setMessage('Still saving, the connection is slow. Keep this open.'),
        SLOW_AFTER_MS
      )
    ]
    return () => {
      timers.forEach(clearTimeout)
      setMessage(null)
    }
  }, [isSaving])

  return (
    <div className={styles.component} role='status'>
      {message && (
        <span className={styles.message}>
          <Loader2 size={14} className={styles.spinner} />
          {message}
        </span>
      )}
    </div>
  )
}
