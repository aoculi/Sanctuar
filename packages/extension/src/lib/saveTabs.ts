import type { BookmarkDraft } from '@/lib/pageCapture'
import type { Bookmark, ManifestV1, Tag } from '@/lib/types'
import { generateId, normalizeUrl } from '@/lib/utils'
import { validateBookmarkInput } from '@/lib/validation'

/** YYYY-MM-DD in the user's own time zone (toISOString would give UTC) */
export function toLocalDateString(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

export type SaveTabsPlan = {
  /** Ready to save in one go, or null when there is nothing new */
  manifest: ManifestV1 | null
  tagName: string
  savedCount: number
  /** Already in the vault, or open in more than one tab */
  duplicateCount: number
  /** Tabs that can't be bookmarked */
  invalidCount: number
}

/**
 * Work out a single manifest update that adds every new tab and the date tag.
 */
export function planSaveTabs(
  manifest: ManifestV1,
  drafts: BookmarkDraft[],
  now = new Date()
): SaveTabsPlan {
  const tagName = toLocalDateString(now)
  const existingTag = manifest.tags?.find(
    (tag) => tag.name.toLowerCase() === tagName
  )
  const tag: Tag = existingTag ?? { id: generateId(), name: tagName }

  const knownUrls = new Set(
    (manifest.items || []).map((item) => normalizeUrl(item.url))
  )
  const timestamp = now.getTime()
  const newItems: Bookmark[] = []
  let duplicateCount = 0
  let invalidCount = 0

  for (const draft of drafts) {
    const bookmark = {
      ...draft,
      title: draft.title.trim() || draft.url,
      tags: [tag.id]
    }
    if (validateBookmarkInput(bookmark)) {
      invalidCount++
      continue
    }
    const key = normalizeUrl(draft.url)
    if (knownUrls.has(key)) {
      duplicateCount++
      continue
    }
    knownUrls.add(key)
    newItems.push({
      ...bookmark,
      id: generateId(),
      created_at: timestamp,
      updated_at: timestamp
    })
  }

  return {
    manifest:
      newItems.length === 0
        ? null
        : {
            ...manifest,
            tags: existingTag ? manifest.tags : [...(manifest.tags || []), tag],
            items: [...(manifest.items || []), ...newItems]
          },
    tagName,
    savedCount: newItems.length,
    duplicateCount,
    invalidCount
  }
}

const tabs = (count: number) => `${count} tab${count === 1 ? '' : 's'}`

/** "2 already saved, 1 can't be bookmarked", or '' when nothing is skipped */
export function describeSkippedTabs(
  plan: Pick<SaveTabsPlan, 'duplicateCount' | 'invalidCount'>
): string {
  const parts: string[] = []
  if (plan.duplicateCount > 0)
    parts.push(`${plan.duplicateCount} already saved`)
  if (plan.invalidCount > 0) {
    parts.push(`${plan.invalidCount} can't be bookmarked`)
  }
  return parts.join(', ')
}

export function describeSaveTabsResult(plan: SaveTabsPlan): string {
  const skipped = describeSkippedTabs(plan)
  if (plan.savedCount === 0) {
    return skipped ? `No new tabs to save (${skipped})` : 'No new tabs to save'
  }
  const saved = `Saved ${tabs(plan.savedCount)} with tag "${plan.tagName}"`
  return skipped ? `${saved}. Skipped: ${skipped}` : saved
}
