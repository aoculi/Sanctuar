/**
 * Some actions remove the button they were started from, which sends keyboard
 * users back to the top of the page. Once the page is updated, move the focus
 * to `getTarget()` instead, unless it is already somewhere useful.
 */
export function recoverFocus(
  getTarget: () => HTMLElement | null | undefined
): void {
  requestAnimationFrame(() => {
    const active = document.activeElement
    const isLost =
      !active ||
      active === document.body ||
      !active.isConnected ||
      // A dialog that is fading out
      !!active.closest('[role="dialog"][data-state="closed"]')
    if (isLost) getTarget()?.focus()
  })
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
