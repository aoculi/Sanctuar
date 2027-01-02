import {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'

/** Rows shown at first, before the others are added and their places known */
const FIRST_ROWS = 50

type Range = { start: number; end: number }

/** The first index from which `isPast` is true; it must stay true after it */
function firstIndex(length: number, isPast: (index: number) => boolean) {
  let low = 0
  let high = length
  while (low < high) {
    const middle = (low + high) >> 1
    if (isPast(middle)) high = middle
    else low = middle + 1
  }
  return low
}

/**
 * For long lists: which rows are on screen or up to one screen away. Only those
 * need their buttons, images and so on. The others stay in the page, with their
 * title and link, so that finding a title in the page, Tab, the links of a screen
 * reader and the scrollbar work as if everything was there. Their tags, checkbox
 * and buttons come as they get near.
 *
 * The rows must be the only children of the element that gets `listRef`.
 */
export function useNearRows<T extends { id: string }>(rows: T[]) {
  const listRef = useRef<HTMLDivElement>(null)
  const [range, setRange] = useState<Range>({ start: 0, end: FIRST_ROWS })
  // Wherever they are, the row that has (or last had) the focus and the one
  // being dragged must not lose what is used in them
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const [draggedId, setDraggedId] = useState<string | null>(null)

  // The page shows with the first rows, the others follow
  const [isComplete, setIsComplete] = useState(rows.length <= FIRST_ROWS)
  useEffect(() => startTransition(() => setIsComplete(true)), [])
  const shownRows = useMemo(
    () => (isComplete ? rows : rows.slice(0, FIRST_ROWS)),
    [rows, isComplete]
  )

  const latestRows = useRef(shownRows)
  useLayoutEffect(() => {
    latestRows.current = shownRows
  })

  const update = useCallback(() => {
    const children = listRef.current?.children
    if (!children?.length) return
    const screen = window.innerHeight
    const rect = (index: number) => children[index]!.getBoundingClientRect()
    const within = (margin: number): Range => ({
      start: firstIndex(
        children.length,
        (index) => rect(index).bottom >= -margin
      ),
      end: firstIndex(
        children.length,
        (index) => rect(index).top > screen + margin
      )
    })
    // Going further than what is needed: not every scroll event moves the range,
    // and a row that gets higher as it is completed cannot move it back and forth
    const needed = within(screen / 2)
    const next = within(screen)
    setRange((current) =>
      current.start <= needed.start && current.end >= needed.end
        ? current
        : next
    )
  }, [])

  // The rows, and what is above them, can move with every change
  useLayoutEffect(update)

  useEffect(() => {
    const rowIdOf = (target: EventTarget | null) => {
      const list = listRef.current
      if (!list || !(target instanceof Node) || !list.contains(target)) {
        return null
      }
      const index = Array.prototype.findIndex.call(
        list.children,
        (row: Element) => row.contains(target)
      )
      return latestRows.current[index]?.id ?? null
    }
    const handleFocus = (event: FocusEvent) => {
      const id = rowIdOf(event.target)
      if (id) setFocusedId(id)
    }
    // A section above opened or closed
    const handleTransitionEnd = (event: TransitionEvent) => {
      if (event.propertyName === 'grid-template-rows') update()
    }
    const handleDragStart = (event: DragEvent) =>
      setDraggedId(rowIdOf(event.target))

    // Captured: scrolling does not bubble, and the list or the page can scroll
    document.addEventListener('scroll', update, {
      capture: true,
      passive: true
    })
    window.addEventListener('resize', update)
    document.addEventListener('transitionend', handleTransitionEnd)
    document.addEventListener('focusin', handleFocus)
    document.addEventListener('dragstart', handleDragStart, true)
    return () => {
      document.removeEventListener('scroll', update, { capture: true })
      window.removeEventListener('resize', update)
      document.removeEventListener('transitionend', handleTransitionEnd)
      document.removeEventListener('focusin', handleFocus)
      document.removeEventListener('dragstart', handleDragStart, true)
    }
  }, [update])

  const focusedIndex = focusedId
    ? shownRows.findIndex((row) => row.id === focusedId)
    : -1
  const isNear = (index: number) =>
    (index >= range.start && index < range.end) ||
    // Where Tab enters the list
    index === 0 ||
    index === shownRows.length - 1 ||
    // With its neighbours, where Tab goes next
    (focusedIndex !== -1 && Math.abs(index - focusedIndex) <= 1) ||
    shownRows[index]?.id === draggedId

  return { listRef, shownRows, isNear }
}
