/**
 * Lock state management for PIN attempts and hard locking
 */

import { PIN_FAILED_ATTEMPTS_THRESHOLD } from '@/lib/pin'
import {
  clearUserLockState,
  getUserLockState,
  setUserLockState,
  type LockState
} from '@/lib/storage'

/**
 * Default lock state - unlocked with no failed attempts
 */
const DEFAULT_LOCK_STATE: LockState = {
  failedPinAttempts: 0,
  lastFailedAttempt: null,
  isHardLocked: false,
  hardLockedAt: null
}

/**
 * Get current lock state from storage for a specific user
 */
export async function getLockState(userId: string): Promise<LockState> {
  return getUserLockState(userId)
}

/**
 * Record a wrong PIN and trigger the hard lock at the threshold
 * @param attemptsLeft - As counted by the server, if it was reached
 */
export async function recordFailedPinAttempt(
  userId: string,
  attemptsLeft?: number
): Promise<LockState> {
  const state = await getLockState(userId)
  // The higher count, or going offline and back would give more attempts
  const failedPinAttempts = Math.max(
    state.failedPinAttempts + 1,
    PIN_FAILED_ATTEMPTS_THRESHOLD - (attemptsLeft ?? Infinity)
  )
  const isHardLocked = failedPinAttempts >= PIN_FAILED_ATTEMPTS_THRESHOLD

  const newState: LockState = {
    failedPinAttempts,
    lastFailedAttempt: Date.now(),
    isHardLocked,
    hardLockedAt: isHardLocked ? Date.now() : state.hardLockedAt
  }

  await setUserLockState(newState, userId)
  return newState
}

/**
 * Reset lock state on successful unlock for a specific user
 */
export async function resetLockState(userId: string): Promise<void> {
  await clearUserLockState(userId)
}
