import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState
} from 'react'

export type ToastType = 'success' | 'error' | 'info'

/** A button in the message. Using it also closes the message. */
export type ToastAction = {
  label: string
  onClick: () => void
  /** Ctrl+Z (or Cmd+Z) does the same while the message shows */
  isUndo?: boolean
}

export type Toast = {
  id: number
  type: ToastType
  message: string
  /** Time on screen in ms; null stays until dismissed */
  duration: number | null
  group?: string
  action?: ToastAction
}

type ToastOptions = {
  duration?: number | null
  /** Replaces the messages of the same group, which it makes out of date */
  group?: string
  action?: ToastAction
}

type ToastActions = {
  success: (message: string, options?: ToastOptions) => void
  error: (message: string, options?: ToastOptions) => void
  info: (message: string, options?: ToastOptions) => void
  /** Close the messages of a group */
  clearGroup: (group: string) => void
  dismiss: (id: number) => void
  clear: () => void
  /** Clear what belongs to the previous screen; see useNavigationProvider */
  clearForNavigation: () => void
}

const DEFAULT_DURATIONS: Record<ToastType, number> = {
  success: 5000,
  info: 5000,
  error: 10000
}

const MAX_TOASTS = 3

// Two contexts, so raising a message doesn't re-render every component that
// can raise one, and the actions are safe to use in effect dependencies
const ToastActionsContext = createContext<ToastActions | null>(null)
const ToastListContext = createContext<Toast[]>([])

/**
 * The one way to tell the user that something worked or failed.
 * Messages are shown and announced by `components/ui/Toaster`.
 */
export function useToast() {
  const context = useContext(ToastActionsContext)
  if (!context) {
    throw new Error('useToast must be used within a ToastProvider')
  }
  return context
}

/** The messages on screen, for the Toaster */
export const useToastList = () => useContext(ToastListContext)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const nextId = useRef(1)
  // Raised in the current tick: "show a message, then change screen" is meant
  // for the next screen, so navigation keeps these
  const justRaised = useRef(new Set<number>())

  const show = useCallback(
    (type: ToastType, message: string, options?: ToastOptions) => {
      const id = nextId.current++
      const { group, action } = options ?? {}
      const duration =
        options?.duration === undefined
          ? DEFAULT_DURATIONS[type]
          : options.duration
      justRaised.current.add(id)
      setTimeout(() => justRaised.current.delete(id), 0)
      setToasts((current) =>
        [
          // The same message again replaces the old one, and is announced again
          ...current.filter(
            (toast) =>
              toast.message !== message && (!group || toast.group !== group)
          ),
          { id, type, message, duration, group, action }
        ].slice(-MAX_TOASTS)
      )
    },
    []
  )

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id))
  }, [])

  const clearGroup = useCallback((group: string) => {
    setToasts((current) => current.filter((toast) => toast.group !== group))
  }, [])

  const clear = useCallback(() => {
    setToasts((current) => (current.length === 0 ? current : []))
  }, [])

  const clearForNavigation = useCallback(() => {
    const keep = new Set(justRaised.current)
    setToasts((current) => current.filter((toast) => keep.has(toast.id)))
  }, [])

  const actions = useMemo<ToastActions>(
    () => ({
      success: (message, options) => show('success', message, options),
      error: (message, options) => show('error', message, options),
      info: (message, options) => show('info', message, options),
      clearGroup,
      dismiss,
      clear,
      clearForNavigation
    }),
    [show, clearGroup, dismiss, clear, clearForNavigation]
  )

  return (
    <ToastActionsContext.Provider value={actions}>
      <ToastListContext.Provider value={toasts}>
        {children}
      </ToastListContext.Provider>
    </ToastActionsContext.Provider>
  )
}
