// Device PIN repository - the server's half of a PIN unlock
import { and, desc, eq, inArray } from 'drizzle-orm'
import { config } from '../config'
import { db } from '../database/db'
import { devicePins, type NewDevicePin, users } from '../database/schema'
import { hashLoginKey, verifyLoginKey } from '../libs/login-key'
import type { Transaction } from './vault.repository'

const isPin = (userId: string, pinId: string) =>
  and(eq(devicePins.userId, userId), eq(devicePins.pinId, pinId))

/**
 * Store or replace the half of a device, with a fresh attempt counter
 * @param proof - Key derived from the PIN, base64
 * @throws if the account was deleted since the request was authenticated
 */
export function setDevicePin(
  pin: Pick<NewDevicePin, 'userId' | 'pinId' | 'share'> & { proof: string }
): void {
  const { userId, pinId, share, proof } = pin
  const values = {
    proofHash: hashLoginKey(proof),
    share,
    failedAttempts: 0,
    updatedAt: Date.now()
  }
  db.transaction(
    (tx) => {
      const user = tx
        .select({ userId: users.userId })
        .from(users)
        .where(eq(users.userId, userId))
        .get()
      if (!user) throw new Error('Account not found')

      tx.insert(devicePins)
        .values({ userId, pinId, ...values })
        .onConflictDoUpdate({
          target: [devicePins.userId, devicePins.pinId],
          set: values
        })
        .run()

      const surplus = tx
        .select({ pinId: devicePins.pinId })
        .from(devicePins)
        .where(eq(devicePins.userId, userId))
        .orderBy(desc(devicePins.updatedAt))
        .all()
        .slice(config.pin.maxPerUser)
        .map((row) => row.pinId)
        .filter((id) => id !== pinId)
      if (surplus.length > 0) {
        tx.delete(devicePins)
          .where(
            and(
              eq(devicePins.userId, userId),
              inArray(devicePins.pinId, surplus)
            )
          )
          .run()
      }
    },
    { behavior: 'immediate' }
  )
}

export type DevicePinResult =
  | { ok: true; share: Buffer }
  | { ok: false; attemptsLeft: number }

/**
 * Hand out the half of a device for a correct PIN. The last wrong one allowed
 * deletes it: from then on, only the password opens the vault on that device.
 * @returns null if there is none
 */
export function openDevicePin(
  userId: string,
  pinId: string,
  proof: string
): DevicePinResult | null {
  // One transaction, so that parallel requests cannot share an attempt
  return db.transaction(
    (tx) => {
      const pin = tx.select().from(devicePins).where(isPin(userId, pinId)).get()
      if (!pin) return null

      if (verifyLoginKey(pin.proofHash, proof)) {
        tx.update(devicePins)
          .set({ failedAttempts: 0, updatedAt: Date.now() })
          .where(isPin(userId, pinId))
          .run()
        return { ok: true as const, share: pin.share }
      }

      const failedAttempts = pin.failedAttempts + 1
      const attemptsLeft = Math.max(0, config.pin.maxAttempts - failedAttempts)
      if (attemptsLeft === 0) {
        tx.delete(devicePins).where(isPin(userId, pinId)).run()
      } else {
        tx.update(devicePins)
          .set({ failedAttempts })
          .where(isPin(userId, pinId))
          .run()
      }
      return { ok: false as const, attemptsLeft }
    },
    { behavior: 'immediate' }
  )
}

export function deleteDevicePin(userId: string, pinId: string): void {
  db.delete(devicePins).where(isPin(userId, pinId)).run()
}

/** Delete the server's half of every PIN of a user, as part of a transaction */
export function deleteDevicePinsIn(tx: Transaction, userId: string): void {
  tx.delete(devicePins).where(eq(devicePins.userId, userId)).run()
}
