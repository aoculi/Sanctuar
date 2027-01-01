import { vi } from 'vitest'

import { shrinkIcon } from '@/lib/icons'

/** A large icon; `name` makes it distinct */
export const largeIcon = (name: string, length = 5_000) =>
  `data:image/png;base64,${name}`.padEnd(length, 'A')

export const smallIcon = (icon: string) =>
  `data:image/webp;base64,${icon.slice(22).replace(/A+$/, '')}`

/**
 * happy-dom cannot draw images. Needs `vi.mock('@/lib/icons', ...)`; the real
 * conversion is checked in Firefox. Icons named "broken" cannot be read.
 */
export function stubShrinkIcon(): void {
  vi.mocked(shrinkIcon).mockImplementation(async (icon) =>
    icon.includes('broken') ? null : smallIcon(icon)
  )
}
