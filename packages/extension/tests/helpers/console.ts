import { format } from 'node:util'
import { vi } from 'vitest'

/**
 * The console of the app. Warnings are normal when something goes wrong, as it
 * does in many tests, and are not printed. An error, which the warnings of React
 * are too, fails the test, unless it says that it expects it.
 */
let errors: string[] = []
let expected: RegExp[] = []

export function watchConsole() {
  errors = []
  expected = []
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    errors.push(format(...args).slice(0, 600))
  })
}

/** For a test in which the app has something to report */
export const expectConsoleError = (...messages: RegExp[]) =>
  void expected.push(...messages)

export const takeUnexpectedErrors = () =>
  errors.filter((error) => !expected.some((message) => message.test(error)))
