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
          include: ['tests/{unit,integration}/**/*.test.{ts,tsx}']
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
          testTimeout: 20_000
        }
      }
    ]
  }
})
