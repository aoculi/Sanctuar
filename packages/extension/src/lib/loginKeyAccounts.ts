/**
 * Remembers on this device which accounts use a login key, also after logout.
 *
 * A dishonest server could claim that such an account still logs in with its
 * password, to be sent it. For the accounts in this list, sign-in refuses.
 */

import { getLoginKeyAccountKey } from '@/lib/constants'
import { uint8ArrayToBase64 } from '@/lib/crypto'
import { getApiUrl, getStorageItem, setStorageItem } from '@/lib/storage'
import { sha256 } from '@noble/hashes/sha2.js'

/**
 * Per server, as the same login can exist on two of them. Hashed so that the
 * logins used on this device cannot be read after a logout.
 */
async function getAccountKey(login: string): Promise<string> {
  const apiUrl = await getApiUrl()
  let server = apiUrl
  try {
    const { origin, pathname } = new URL(apiUrl)
    server = origin + pathname.replace(/\/+$/, '')
  } catch {
    // Keep the address as typed
  }
  const id = sha256(new TextEncoder().encode(`${server}\n${login.trim()}`))
  return getLoginKeyAccountKey(uint8ArrayToBase64(id))
}

export async function rememberLoginKeyAccount(login: string): Promise<void> {
  await setStorageItem(await getAccountKey(login), true)
}

export async function isLoginKeyAccount(login: string): Promise<boolean> {
  return (await getStorageItem(await getAccountKey(login))) === true
}
