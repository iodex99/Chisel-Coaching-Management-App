import { defineConfig } from 'vitest/config'
import { resolve } from 'path'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    globals: true,
    // The auth tests run many deliberately slow scrypt derivations; with every
    // file running in parallel they can exceed the 5 s default on a busy machine.
    testTimeout: 30_000,
    hookTimeout: 30_000
  },
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@main': resolve(__dirname, 'src/main')
    }
  }
})
