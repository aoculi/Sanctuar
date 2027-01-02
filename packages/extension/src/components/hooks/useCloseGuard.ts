import { useContext, useEffect } from 'react'

import { ConfirmContext } from '@/components/hooks/providers/useConfirmProvider'
import { useLatest } from '@/components/hooks/useLatest'

import { DialogGuardContext } from '@/components/ui/Dialog'

/**
 * For a form inside a `Dialog`: ask before what was typed is thrown away,
 * however the dialog is closed, and keep it open while it is being saved.
 *
 * Returns what a Cancel button calls with the way to close.
 */
export function useCloseGuard({
  hasChanges,
  isSaving
}: {
  hasChanges: boolean
  isSaving: boolean
}) {
  const guard = useContext(DialogGuardContext)
  const confirm = useContext(ConfirmContext)
  const latest = useLatest({ hasChanges, isSaving, confirm })

  const leave = async (close: () => void) => {
    const { hasChanges, isSaving, confirm } = latest.current
    if (isSaving) return
    if (hasChanges && confirm) {
      const confirmed = await confirm({
        title: 'Discard your changes?',
        description: 'What you typed has not been saved.',
        confirmLabel: 'Discard',
        cancelLabel: 'Keep editing'
      })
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
