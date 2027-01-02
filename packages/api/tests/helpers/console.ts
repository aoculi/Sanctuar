import { spyOn } from 'bun:test'

/** Collect what is logged as an error, instead of printing it, until the test ends */
export function catchErrors(): string[] {
  const lines: string[] = []
  spyOn(console, 'error').mockImplementation((...args) => {
    lines.push(args.join(' '))
  })
  return lines
}
