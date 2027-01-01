import { CheckCircle, Info, TriangleAlert, X } from 'lucide-react'
import { useEffect, useState } from 'react'

import {
  useToast,
  useToastList,
  type Toast
} from '@/components/hooks/providers/useToastProvider'
import { useLatest } from '@/components/hooks/useLatest'

import styles from './styles.module.css'

const ICONS = {
  success: CheckCircle,
  info: Info,
  error: TriangleAlert
}

const TEXT_FIELDS =
  'input:not([type="checkbox"]):not([type="radio"]), textarea, [contenteditable]'

function ToastItem({ toast }: { toast: Toast }) {
  const { dismiss } = useToast()
  const [isHovered, setIsHovered] = useState(false)
  const [isFocused, setIsFocused] = useState(false)
  const isPaused = isHovered || isFocused
  const Icon = ICONS[toast.type]
  const { action } = toast

  const runAction = () => {
    dismiss(toast.id)
    action?.onClick()
  }

  const latestRunAction = useLatest(runAction)
  const isUndo = !!action?.isUndo
  useEffect(() => {
    if (!isUndo) return
    const handleKeyDown = (event: KeyboardEvent) => {
      const isShortcut =
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === 'z'
      if (!isShortcut || event.defaultPrevented || event.repeat) return
      // There, it undoes what was typed
      const target = event.target as HTMLElement | null
      if (target?.closest?.(TEXT_FIELDS)) return
      // The page behind a dialog must not change
      if (document.querySelector('[role="dialog"][data-state="open"]')) return
      event.preventDefault()
      latestRunAction.current()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isUndo, latestRunAction])

  // The countdown restarts after the pointer or the focus leaves the message
  useEffect(() => {
    if (isPaused || toast.duration === null) return
    const timer = setTimeout(() => dismiss(toast.id), toast.duration)
    return () => clearTimeout(timer)
  }, [isPaused, toast.id, toast.duration, dismiss])

  return (
    <div
      className={styles.toast}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      onFocus={() => setIsFocused(true)}
      onBlur={() => setIsFocused(false)}
    >
      <Icon size={16} className={`${styles.icon} ${styles[toast.type]}`} />
      <span className={styles.message}>{toast.message}</span>
      {action && (
        <button
          type='button'
          className={styles.action}
          onClick={runAction}
          title={isUndo ? `${action.label} (Ctrl/⌘+Z)` : undefined}
          aria-keyshortcuts={isUndo ? 'Control+Z Meta+Z' : undefined}
        >
          {action.label}
        </button>
      )}
      <button
        type='button'
        className={styles.dismiss}
        onClick={() => dismiss(toast.id)}
        aria-label='Dismiss message'
      >
        <X size={14} />
      </button>
    </div>
  )
}

/**
 * Shows the messages raised with `useToast`. The two live regions are always
 * in the page, because screen readers only announce changes inside a region
 * they already know.
 *
 * `floating` sits above the page (library); `inline` takes its place in the
 * layout, so it can't cover the buttons of the small popup.
 */
export default function Toaster({
  placement = 'floating'
}: {
  placement?: 'floating' | 'inline'
}) {
  const toasts = useToastList()
  const errors = toasts.filter((toast) => toast.type === 'error')
  const others = toasts.filter((toast) => toast.type !== 'error')

  return (
    <div className={`${styles.component} ${styles[placement]}`} data-toaster=''>
      <div role='status' aria-live='polite' className={styles.region}>
        {others.map((toast) => (
          <ToastItem key={toast.id} toast={toast} />
        ))}
      </div>
      <div role='alert' aria-live='assertive' className={styles.region}>
        {errors.map((toast) => (
          <ToastItem key={toast.id} toast={toast} />
        ))}
      </div>
    </div>
  )
}
