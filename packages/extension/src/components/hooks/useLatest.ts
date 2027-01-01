import { useLayoutEffect, useRef } from 'react'

/**
 * The value from the latest render, for code that goes on after an `await`.
 * Without it, an action confirmed in a dialog would save the bookmarks as they
 * were when the dialog opened.
 */
export function useLatest<T>(value: T) {
  const ref = useRef(value)
  useLayoutEffect(() => {
    ref.current = value
  })
  return ref
}
