import { useIsMutating } from '@tanstack/react-query'

/** Sign in, register, unlock or opening the local copy (see hooks/queries) */
function isUnlockMutation(mutation: { options: { mutationKey?: unknown } }) {
  const key = mutation.options.mutationKey
  return (
    Array.isArray(key) &&
    (key[0] === 'pin' ||
      key[0] === 'password' ||
      key[0] === 'local-copy' ||
      (key[0] === 'auth' && (key[1] === 'login' || key[1] === 'register')))
  )
}

/**
 * Is the vault being opened? Its key is stored a moment before the bookmarks are
 * loaded, so it already counts as unlocked for the last part.
 */
export function useIsUnlocking(): boolean {
  return useIsMutating({ predicate: isUnlockMutation }) > 0
}
