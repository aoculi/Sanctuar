// Which replaced manifests are kept

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** The latest versions are kept whatever their age, to undo a recent mistake */
export const LATEST_KEPT = 10

/**
 * Of older versions, those that were current at a full hour, at 0, 6, 12 and 18
 * o'clock, and at midnight (UTC).
 *
 * This is what protects against someone with a stolen session, who can save any
 * number of useless versions: what was current at a past moment is a fact that no
 * later save changes, so none of them can take the place of a good version.
 * Counting versions, or keeping the last one of each hour, would not have that
 * property.
 */
export const SNAPSHOTS = [
  { every: HOUR, for: DAY },
  { every: 6 * HOUR, for: 7 * DAY },
  { every: DAY, for: 30 * DAY }
]

/**
 * Most versions one vault can have, which bounds its storage to this times the
 * size limit of a manifest. Nothing is refused or dropped early at that point.
 */
export const MAX_VERSIONS =
  LATEST_KEPT + SNAPSHOTS.reduce((sum, s) => sum + s.for / s.every + 2, 0)

export type ReplacedVersion = {
  version: number
  createdAt: number
  replacedAt: number
}

/**
 * @param versions - All replaced versions of one vault
 * @returns The versions to delete
 */
export function findExpiredVersions(
  versions: ReplacedVersion[],
  now: number
): number[] {
  return [...versions]
    .sort((a, b) => b.version - a.version)
    .slice(LATEST_KEPT)
    .filter(
      ({ createdAt, replacedAt }) =>
        !SNAPSHOTS.some(
          (snapshot) =>
            Math.floor(createdAt / snapshot.every) <
              Math.floor(replacedAt / snapshot.every) &&
            // One interval more: the last snapshot before an attack can be from
            // that much earlier, and must last as long after the attack
            now - replacedAt < snapshot.for + snapshot.every
        )
    )
    .map(({ version }) => version)
}
