import type { PendingSave } from '@/lib/pendingSave'

/** No answer to a save, and no way to find out whether the server has it */
export class UnconfirmedSaveError extends Error {
  /**
   * @param sent - What may have arrived. Without it nothing was sent this time, as
   *   an earlier save is still in doubt
   */
  constructor(readonly sent?: Pick<PendingSave, 'version' | 'nonce'>) {
    super(
      'The server did not answer, so this may or may not be saved. You can try again: it will not be saved twice.'
    )
    this.name = 'UnconfirmedSaveError'
  }
}

/** A change was not sent, as an earlier save turned out to have arrived */
export class EarlierSaveError extends Error {
  /** @param nonce - Of that save, if it is what the server has now */
  constructor(readonly nonce: string | null) {
    super(
      nonce
        ? 'An earlier change was saved after all, so this one was not sent. Check your bookmarks, then try again if needed.'
        : 'Your vault changed while the server did not answer, so this was not sent. Check your bookmarks, then try again if needed.'
    )
    this.name = 'EarlierSaveError'
  }
}

/**
 * What to tell the user about an error.
 * @param what - Such as "Failed to save bookmark". Left out when that is not known
 */
export function describeFailure(what: string, error: unknown): string {
  if (
    error instanceof UnconfirmedSaveError ||
    error instanceof EarlierSaveError
  ) {
    return error.message
  }
  // API errors are plain objects, not Error instances
  return `${what}: ${(error as Error | undefined)?.message || 'Unknown error'}`
}
