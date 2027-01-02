/** No answer to a save, and no way to find out whether the server has it */
export class UnconfirmedSaveError extends Error {
  constructor() {
    super(
      'The server did not answer, so this may or may not be saved. You can try again: it will not be saved twice.'
    )
    this.name = 'UnconfirmedSaveError'
  }
}

/** A change was not sent, as an earlier save turned out to have arrived */
export class EarlierSaveError extends Error {
  /** @param isLast - What the server has now is that save */
  constructor(readonly isLast: boolean) {
    super(
      isLast
        ? 'Your last change was saved after all.'
        : 'Your vault changed while the server did not answer. Check whether your last change is there, then try again if it is not.'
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
