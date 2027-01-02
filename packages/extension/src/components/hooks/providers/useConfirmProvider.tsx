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

type Choices<T extends string> = Omit<ConfirmOptions, 'confirmLabel'> & {
  choices: { value: T; label: string }[]
}
type Confirm = (options: ConfirmOptions) => Promise<boolean>
/** @returns null if it was cancelled */
type Choose = <T extends string>(options: Choices<T>) => Promise<T | null>

export const ConfirmContext = createContext<Confirm | null>(null)
const ChooseContext = createContext<Choose | null>(null)

/** Ask before doing something: `if (await confirm({ … })) …` */
export function useConfirm() {
  const context = useContext(ConfirmContext)
  if (!context) {
    throw new Error('useConfirm must be used within a ConfirmProvider')
  }
  return context
}

/** Ask which of several things to do */
export function useChoose() {
  const context = useContext(ChooseContext)
  if (!context) {
    throw new Error('useChoose must be used within a ConfirmProvider')
  }
  return context
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [options, setOptions] = useState<Choices<string> | null>(null)
  const [isOpen, setIsOpen] = useState(false)
  const resolveRef = useRef<((choice: string | null) => void) | null>(null)

  const ask = useCallback((nextOptions: Choices<string>) => {
    resolveRef.current?.(null)
    setOptions(nextOptions)
    setIsOpen(true)
    return new Promise<string | null>((resolve) => {
      resolveRef.current = resolve
      nextOptions.signal?.addEventListener('abort', () => {
        // Unless it is another question by now
        if (resolveRef.current === resolve) answerRef.current(null)
      })
    })
  }, [])
  const confirm = useCallback<Confirm>(
    async ({ confirmLabel, ...rest }) => {
      const choices = [{ value: 'confirm', label: confirmLabel }]
      return (await ask({ ...rest, choices })) !== null
    },
    [ask]
  )

  const answer = (choice: string | null) => {
    setIsOpen(false)
    resolveRef.current?.(choice)
    resolveRef.current = null
  }
  const answerRef = useLatest(answer)

  return (
    <ConfirmContext.Provider value={confirm}>
      <ChooseContext.Provider value={ask as Choose}>
        {children}
      </ChooseContext.Provider>
      <Dialog
        title={options?.title ?? ''}
        description={options?.description}
        open={isOpen}
        onClose={() => answer(null)}
        width={380}
        showCloseButton={false}
      >
        {/* Cancel comes first, so it has the focus when the dialog opens */}
        <div className={styles.actions}>
          <Button
            type='button'
            variant='ghost'
            color='light'
            onClick={() => answer(null)}
          >
            {options?.cancelLabel ?? 'Cancel'}
          </Button>
          {options?.choices.map(({ value, label }) => (
            <Button key={value} type='button' onClick={() => answer(value)}>
              {label}
            </Button>
          ))}
        </div>
      </Dialog>
    </ConfirmContext.Provider>
  )
}
