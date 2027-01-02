import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useRef,
  useState
} from 'react'

import { useLatest } from '@/components/hooks/useLatest'

import Button from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'

import styles from './useConfirmProvider.module.css'

export type ConfirmOptions = {
  title: string
  description?: string
  confirmLabel: string
  /** Default: "Cancel" */
  cancelLabel?: string
  /** Aborted when there is nothing left to ask */
  signal?: AbortSignal
}

type Confirm = (options: ConfirmOptions) => Promise<boolean>

export const ConfirmContext = createContext<Confirm | null>(null)

/** Ask before doing something: `if (await confirm({ … })) …` */
export function useConfirm() {
  const context = useContext(ConfirmContext)
  if (!context) {
    throw new Error('useConfirm must be used within a ConfirmProvider')
  }
  return context
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [options, setOptions] = useState<ConfirmOptions | null>(null)
  const [isOpen, setIsOpen] = useState(false)
  const resolveRef = useRef<((confirmed: boolean) => void) | null>(null)

  const confirm = useCallback<Confirm>((nextOptions) => {
    resolveRef.current?.(false)
    setOptions(nextOptions)
    setIsOpen(true)
    return new Promise<boolean>((resolve) => {
      resolveRef.current = resolve
      nextOptions.signal?.addEventListener('abort', () => {
        // Unless it is another question by now
        if (resolveRef.current === resolve) answerRef.current(false)
      })
    })
  }, [])

  const answer = (confirmed: boolean) => {
    setIsOpen(false)
    resolveRef.current?.(confirmed)
    resolveRef.current = null
  }
  const answerRef = useLatest(answer)

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <Dialog
        title={options?.title ?? ''}
        description={options?.description}
        open={isOpen}
        onClose={() => answer(false)}
        width={380}
        showCloseButton={false}
      >
        {/* Cancel comes first, so it has the focus when the dialog opens */}
        <div className={styles.actions}>
          <Button
            type='button'
            variant='ghost'
            color='light'
            onClick={() => answer(false)}
          >
            {options?.cancelLabel ?? 'Cancel'}
          </Button>
          <Button type='button' onClick={() => answer(true)}>
            {options?.confirmLabel}
          </Button>
        </div>
      </Dialog>
    </ConfirmContext.Provider>
  )
}
