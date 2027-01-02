import { useEffect, useRef, useState } from 'react'

import { useToast } from '@/components/hooks/providers/useToastProvider'
import {
  describeFailure,
  EarlierSaveError,
  UnconfirmedSaveError
} from '@/lib/errors'

/**
 * Saves the form of a dialog, and then closes it. A dialog that was closed before
 * the save ended may be open again by then, with something else in it: it is left
 * alone.
 *
 * @param onClose - Use the `close` in the result instead, everywhere else
 */
export function useFormSave(onClose: () => void) {
  const toast = useToast()
  const [isSaving, setIsSaving] = useState(false)
  /** Goes up when the form is closed or sent */
  const attemptRef = useRef(0)
  /** What was sent without getting an answer, and with which save */
  const unconfirmedRef = useRef<{ data: string; nonce: string } | null>(null)

  useEffect(
    () => () => {
      attemptRef.current++
    },
    []
  )

  const close = () => {
    attemptRef.current++
    unconfirmedRef.current = null
    setIsSaving(false)
    onClose()
  }

  const save = async (
    data: unknown,
    action: () => Promise<unknown>,
    messages: { done?: string; failed: string }
  ) => {
    const attempt = ++attemptRef.current
    const sent = JSON.stringify(data)
    setIsSaving(true)
    try {
      try {
        await action()
      } catch (error) {
        // The same again, and it turns out that it had arrived
        const isSaved =
          error instanceof EarlierSaveError &&
          error.nonce !== null &&
          unconfirmedRef.current?.nonce === error.nonce &&
          unconfirmedRef.current.data === sent
        if (!isSaved) throw error
      }
      if (messages.done) toast.success(messages.done)
      if (attempt === attemptRef.current) close()
    } catch (error) {
      // The form stays open with what was typed
      toast.error(describeFailure(messages.failed, error))
      if (attempt !== attemptRef.current) return
      if (error instanceof UnconfirmedSaveError && error.sent) {
        unconfirmedRef.current = { data: sent, nonce: error.sent.nonce }
      }
      setIsSaving(false)
    }
  }

  return { isSaving, save, close }
}
