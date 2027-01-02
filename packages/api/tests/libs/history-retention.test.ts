import { describe, expect, it } from 'bun:test'

import {
  findExpiredVersions,
  LATEST_KEPT,
  MAX_VERSIONS,
  type ReplacedVersion
} from '../../src/libs/history-retention'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const START = Date.UTC(2027, 0, 10)
/** These go through many saves, which takes a while on a busy machine */
const TIMEOUT = 60_000

/** What is left after saving at each of these times, pruning at each save */
function history(savedAt: number[]) {
  let kept: ReplacedVersion[] = []
  let most = 0
  for (let i = 1; i < savedAt.length; i++) {
    kept.push({
      version: i,
      createdAt: savedAt[i - 1],
      replacedAt: savedAt[i]
    })
    const expired = findExpiredVersions(kept, savedAt[i])
    kept = kept.filter(({ version }) => !expired.includes(version))
    most = Math.max(most, kept.length)
  }
  return { kept, most }
}

const every = (interval: number, from: number, to: number) => {
  const times = []
  for (let time = from; time < to; time += interval) times.push(time)
  return times
}

describe('findExpiredVersions', () => {
  it('keeps the latest versions whatever their age', () => {
    const { kept } = history(every(100 * DAY, START, START + 3000 * DAY))
    expect(kept).toHaveLength(LATEST_KEPT)
  })

  it('keeps one version per day for a month of ordinary use', () => {
    const saves = every(DAY, START + 9 * HOUR, START + 60 * DAY)
    const { kept } = history(saves)
    const oldest = saves.at(-1)! - kept[0].replacedAt
    expect(kept).toHaveLength(31)
    expect(oldest).toBe(30 * DAY)
  })

  // The attacker may pick any rate. A good version is saved often until the
  // attack begins, in the middle of an hour and of a day
  it.each([
    ['every second', 1000],
    ['every minute', MINUTE],
    ['every 20 minutes', 20 * MINUTE],
    ['every hour', HOUR],
    ['every 5 hours', 5 * HOUR]
  ])(
    'survives junk saved %s',
    (_, rate) => {
      const attack = START + 10 * DAY + 11 * HOUR + 59 * MINUTE
      const good = every(7 * MINUTE, START, attack)
      const lastGood = good.length

      // Noticed after / the last good version left is at most this much older
      for (const [noticed, loss] of [
        [DAY, HOUR],
        [7 * DAY, 6 * HOUR],
        [30 * DAY, DAY]
      ]) {
        // A junk save each second for a month would take long to simulate
        if (noticed / rate > 200_000) continue
        const { kept } = history([
          ...good,
          ...every(rate, attack, attack + noticed)
        ])
        const left = kept.filter(({ version }) => version <= lastGood)
        const latest = Math.max(...left.map(({ replacedAt }) => replacedAt))
        expect(attack - latest).toBeLessThanOrEqual(loss)
      }
    },
    TIMEOUT
  )

  it(
    'never has more versions than the stated maximum',
    () => {
      for (const rate of [
        MINUTE,
        10 * MINUTE,
        59 * MINUTE,
        HOUR,
        61 * MINUTE
      ]) {
        const { most } = history(every(rate, START + 1, START + 40 * DAY))
        expect(most).toBeGreaterThan(60)
        expect(most).toBeLessThanOrEqual(MAX_VERSIONS)
      }
    },
    TIMEOUT
  )

  it('copes with a clock that went back', () => {
    const now = START
    const versions = Array.from({ length: 20 }, (_, i) => ({
      version: i + 1,
      createdAt: now + DAY,
      replacedAt: now
    }))
    expect(findExpiredVersions(versions, now)).toHaveLength(20 - LATEST_KEPT)
  })
})
