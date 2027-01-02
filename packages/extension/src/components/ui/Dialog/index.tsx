import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { createContext, type MutableRefObject, useRef } from 'react'

import { wrapTab } from '@/lib/focus'

import Button from '@/components/ui/Button'

import styles from './styles.module.css'

/** Set by `useCloseGuard` in the dialog: decides whether `close` is called */
type DialogGuard = (close: () => void) => void

export const DialogGuardContext =
  createContext<MutableRefObject<DialogGuard | null> | null>(null)

interface DialogProps {
  title: string
  description?: string
  children: React.ReactNode
  trigger?: React.ReactNode
  open?: boolean
  onClose?: () => void
  width?: number
  showCloseButton?: boolean
}

export function Dialog({
  title,
  description,
  children,
  trigger,
  open,
  onClose,
  width = 400,
  showCloseButton = true
}: DialogProps) {
  // Radix only gives the focus back to a `trigger`. Without one, remember what
  // had it, before anything inside the dialog takes it.
  const wasOpen = useRef(false)
  const returnFocusTo = useRef<Element | null>(null)
  if (open && !wasOpen.current) returnFocusTo.current = document.activeElement
  wasOpen.current = !!open

  const handleCloseAutoFocus = (event: Event) => {
    if (trigger) return
    event.preventDefault()
    // Unless the action moved the focus somewhere more useful
    const isLost =
      !document.activeElement || document.activeElement === document.body
    if (isLost && returnFocusTo.current instanceof HTMLElement) {
      returnFocusTo.current.focus()
    }
  }

  const guard = useRef<DialogGuard | null>(null)
  const handleOpenChange = (isOpen: boolean) => {
    if (isOpen || !onClose) return
    if (guard.current) guard.current(onClose)
    else onClose()
  }

  return (
    <DialogPrimitive.Root open={open} onOpenChange={handleOpenChange}>
      {trigger && (
        <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger>
      )}
      <DialogPrimitive.Overlay
        className={styles.overlay}
        // A click here must not take the focus out of the dialog, or of the
        // question that it opens
        onMouseDown={(event) => event.preventDefault()}
      />
      <DialogPrimitive.Content
        style={{ width }}
        className={styles.content}
        onCloseAutoFocus={handleCloseAutoFocus}
        // Radix does this too, but stops for a moment after a list inside the
        // dialog closes: quick tabbing would then reach the page behind
        onKeyDown={(event) => wrapTab(event, event.currentTarget)}
        onInteractOutside={(event) => {
          // Dismissing a message must not close the dialog under it
          const target = event.target as HTMLElement | null
          if (target?.closest?.('[data-toaster]')) event.preventDefault()
        }}
        {...(description ? {} : { 'aria-describedby': undefined })}
      >
        <div className={styles.header}>
          <div>
            <DialogPrimitive.Title className={styles.title}>
              {title}
            </DialogPrimitive.Title>
            {description && (
              <DialogPrimitive.Description className={styles.description}>
                {description}
              </DialogPrimitive.Description>
            )}
          </div>
          {showCloseButton && (
            <DialogPrimitive.Close asChild>
              <Button
                asIcon={true}
                color='light'
                variant='solid'
                size='sm'
                aria-label='Close'
              >
                <X strokeWidth={1} size={18} />
              </Button>
            </DialogPrimitive.Close>
          )}
        </div>
        <DialogGuardContext.Provider value={guard}>
          {children}
        </DialogGuardContext.Provider>
      </DialogPrimitive.Content>
    </DialogPrimitive.Root>
  )
}
