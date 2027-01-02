import { useContext, useEffect, useRef } from 'react'

import { ConfirmContext } from '@/components/hooks/providers/useConfirmProvider'
import { useLatest } from '@/components/hooks/useLatest'

import { DialogGuardContext } from '@/components/ui/Dialog'

const DISCARD = {
  title: 'Discard your changes?',
  description: 'What you typed has not been saved.',
  confirmLabel: 'Discard',
  cancelLabel: 'Keep editing'
}
const LEAVE_SAVE = {
  title: 'Close without waiting?',
  description:
    'This is still being saved, and that goes on. If it fails, what you typed is lost.',
  confirmLabel: 'Close',
  cancelLabel: 'Keep waiting'
}

/**
 * For a form inside a `Dialog`: ask before what was typed is thrown away,
 * however the dialog is closed.
 *
 * Returns what a Cancel button calls with the way to close.
 */
export function useCloseGuard({
  hasChanges,
  isSaving,
  mustWait = false
}: {
  hasChanges: boolean
  isSaving: boolean
  /** Stay open until the save has ended. Only for one that soon does */
  mustWait?: boolean
}) {
  const guard = useContext(DialogGuardContext)
  const confirm = useContext(ConfirmContext)

  // Asking whether to wait makes no sense once the save has ended
  const savingRef = useRef<AbortController | null>(null)
  useEffect(() => {
    if (!isSaving) return
    const saving = new AbortController()
    savingRef.current = saving
    return () => {
      savingRef.current = null
      saving.abort()
    }
  }, [isSaving])

  const leave = async (close: () => void) => {
    if (isSaving && mustWait) return
    if (confirm && (isSaving || hasChanges)) {
      const confirmed = await confirm(
        isSaving
          ? { ...LEAVE_SAVE, signal: savingRef.current?.signal }
          : DISCARD
      )
      if (!confirmed) return
    }
    close()
  }

  const latestLeave = useLatest(leave)
  useEffect(() => {
    if (!guard) return
    guard.current = (close) => void latestLeave.current(close)
    return () => {
      guard.current = null
    }
  }, [guard, latestLeave])

  return leave
}
