// Deletes sessions that ended long ago
import { config } from '../config'
import { logError } from '../libs/errors'
import { parseExpirationToMs } from '../libs/jwt'
import * as sessionRepository from '../repositories/session.repository'

const INTERVAL_MS = 24 * 60 * 60 * 1000

/**
 * Delete sessions once they have been over for so long that no device needs to
 * hear why. A failure only waits for the next time.
 */
export async function cleanUpSessions(): Promise<void> {
  try {
    const keptFor = parseExpirationToMs(config.jwt.sessionKeptFor)
    const deleted = await sessionRepository.deleteExpiredSessions(
      Date.now() - keptFor
    )
    if (deleted > 0) console.log(`Old sessions deleted: ${deleted}`)
  } catch (error) {
    logError('Session clean-up failed', error)
  }
}

/** Clean up now and once a day, for as long as the server runs */
export function startSessionCleanUp(): void {
  void cleanUpSessions()
  setInterval(cleanUpSessions, INTERVAL_MS).unref()
}
