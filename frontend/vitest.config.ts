/**
 * Vitest configuration for the ElectroFISH frontend.
 *
 *   npm test          # one pass, CI-shaped (vitest run)
 *   npm run test:watch
 *   npx vitest run src/lib/__tests__/plot-ops.test.ts
 *
 * Deliberately NOT a browser environment: every module under test here is
 * pure — reducers, maths, string building — with no React, no d3 and no DOM.
 * That keeps the suite at well under a second and means no jsdom dependency.
 * If a component test is ever added it should bring its own environment via a
 * `// @vitest-environment jsdom` docblock rather than slowing this config down.
 *
 * Kept separate from vite.config.ts on purpose: the app config carries the
 * react plugin and the /api dev proxy, neither of which a pure unit run needs.
 */

import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // Mirrors the `@/*` path alias in tsconfig.app.json and vite.config.ts.
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    // Explicit imports (`import { describe, it, expect } from "vitest"`) rather
    // than globals, so the test files type-check under the app's tsconfig
    // without adding "vitest/globals" to its `types` array.
    globals: false,
    environment: "node",
    include: ["src/**/*.test.ts"],
    // dist/ holds a production build; node_modules needs no explanation.
    exclude: ["node_modules/**", "dist/**"],
    restoreMocks: true,
  },
});
