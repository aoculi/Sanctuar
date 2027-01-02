import path from 'path'
import { defineConfig } from 'vitest/config'

const shared = {
  environment: 'happy-dom',
  globals: true,
  clearMocks: true,
  restoreMocks: true,
  sequence: { hooks: 'list' as const }
}

export default defineConfig({
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
  test: {
    projects: [
      {
        extends: true,
        test: {
          ...shared,
          name: 'unit',
          setupFiles: ['./tests/setup.ts'],
          include: ['tests/unit/**/*.test.{ts,tsx}']
        }
      },
      {
        // The real extension with the real API: see tests/README.md
        extends: true,
        test: {
          ...shared,
          name: 'journeys',
          setupFiles: ['./tests/journeys/support/setup.ts'],
          include: ['tests/journeys/**/*.test.ts'],
          // For slow machines: a whole journey takes up to 5 seconds on a fast one
          testTimeout: 60_000,
          hookTimeout: 30_000
        }
      }
    ]
  }
})
