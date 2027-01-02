import { format } from 'node:util'
import { vi } from 'vitest'

/**
 * The console of the pages and the background. Warnings are normal when something
 * goes wrong, as it does in many journeys, and are not printed. An error fails the
 * test, unless it says that it expects it.
 */
let errors: string[] = []
let expected: RegExp[] = []

export function watchConsole() {
  errors = []
  expected = []
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    errors.push(format(...args).split('\n')[0])
  })
}

/** For a journey in which the app has something to report */
export const expectConsoleError = (...messages: RegExp[]) =>
  void expected.push(...messages)

export const takeUnexpectedErrors = () =>
  errors.filter((error) => !expected.some((message) => message.test(error)))
