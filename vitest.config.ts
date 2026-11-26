import { defineConfig } from 'vitest/config';

// Web tests opt into jsdom with a per-file `// @vitest-environment jsdom` docblock.
export default defineConfig({
  test: { include: ['tests/**/*.test.{ts,tsx}'], environment: 'node' },
});
