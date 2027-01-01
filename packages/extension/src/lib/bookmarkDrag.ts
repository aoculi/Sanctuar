/**
 * Dragging bookmarks from a list onto a collection. The data travels with the
 * drag itself, so the lists and the collection tree don't share any state.
 */
const BOOKMARK_DRAG_TYPE = 'application/x-sanctuar-bookmark'

export function setDraggedBookmarks(dataTransfer: DataTransfer, ids: string[]) {
  dataTransfer.effectAllowed = 'move'
  dataTransfer.setData(BOOKMARK_DRAG_TYPE, JSON.stringify(ids))
}

/** Works during the whole drag; the ids themselves are only readable on drop */
export function hasDraggedBookmarks(
  dataTransfer: DataTransfer | null | undefined
): boolean {
  return Array.from(dataTransfer?.types ?? []).includes(BOOKMARK_DRAG_TYPE)
}

export function getDraggedBookmarks(dataTransfer: DataTransfer): string[] {
  try {
    const ids = JSON.parse(dataTransfer.getData(BOOKMARK_DRAG_TYPE))
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []
  } catch {
    return []
  }
}
