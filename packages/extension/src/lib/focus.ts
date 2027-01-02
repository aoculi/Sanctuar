/** The page can be updated a little after the action is done */
const RECOVER_MS = 500

function isFocusLost(): boolean {
  const active = document.activeElement
  return (
    !active ||
    active === document.body ||
    !active.isConnected ||
    // A dialog that is fading out
    !!active.closest('[role="dialog"][data-state="closed"]')
  )
}

let stopRecovering = () => {}

/**
 * Some actions remove the button they were started from, which sends keyboard
 * users back to the top of the page. Once the page is updated, move the focus
 * to `getTarget()` instead, unless it is already somewhere useful or the user
 * has gone on.
 */
export function recoverFocus(
  getTarget: () => HTMLElement | null | undefined
): void {
  stopRecovering()
  const end = performance.now() + RECOVER_MS
  const goneOn = new AbortController()
  stopRecovering = () => goneOn.abort()
  for (const type of ['keydown', 'pointerdown']) {
    document.addEventListener(type, stopRecovering, {
      capture: true,
      signal: goneOn.signal
    })
  }

  const check = () => {
    if (goneOn.signal.aborted) return
    if (isFocusLost()) getTarget()?.focus()
    if (performance.now() < end) requestAnimationFrame(check)
    else goneOn.abort()
  }
  requestAnimationFrame(check)
}

const TABBABLE = 'a[href], button, input, select, textarea, [tabindex]'

/**
 * Keeps Tab inside `container`, going from its last control to its first and
 * back. Call it on keydown.
 */
export function wrapTab(
  event: Pick<
    KeyboardEvent,
    'key' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey' | 'preventDefault'
  >,
  container: HTMLElement
): void {
  if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) {
    return
  }
  const controls = Array.from(
    container.querySelectorAll<HTMLElement>(TABBABLE)
  ).filter(
    (el) =>
      el.tabIndex >= 0 &&
      !el.matches(':disabled, [type="hidden"]') &&
      !el.closest('[inert]') &&
      el.getClientRects().length > 0
  )
  const [from, to] = event.shiftKey
    ? [controls.at(0), controls.at(-1)]
    : [controls.at(-1), controls.at(0)]
  if (from && document.activeElement === from) {
    event.preventDefault()
    to?.focus()
  }
}
