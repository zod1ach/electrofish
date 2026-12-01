/**
 * ESLint flat config for the ElectroFISH frontend.
 *
 * Scope on purpose:
 *  - `typescript-eslint` recommended (non type-checked): fast, and `tsc -b`
 *    with `strict` + `noUnusedLocals` already covers the type-aware ground.
 *  - `eslint-plugin-react-hooks` recommended: the rules-of-hooks and
 *    exhaustive-deps rules the disable comments refer to.
 *
 * Run with `npm run lint` (or `npm run lint:fix`). CI runs it on every push.
 */

import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    /* Build output, dependencies and generated assets are never linted. */
    ignores: ["dist/**", "node_modules/**", "coverage/**", "public/**"],
  },

  js.configs.recommended,
  ...tseslint.configs.recommended,

  {
    /* Snippets meant to be pasted into the running page (e.g. the UI audit,
     * `scripts/ui-audit.js`) run in the browser, not in Node. */
    files: ["scripts/**/*.js"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "script",
      globals: { ...globals.browser },
    },
  },

  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2023,
      globals: { ...globals.browser, ...globals.es2023 },
    },
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,

      /* `tsc -b` reports unused locals (tsconfig.app.json `noUnusedLocals`),
       * so ESLint's copy would only duplicate the error. Keep the rule on for
       * the underscore convention but let TypeScript own the failures. */
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],

      /* An error, so a new `any` fails CI. Type the d3/MapLibre surface
       * instead, or use `unknown` and narrow. */
      "@typescript-eslint/no-explicit-any": "error",

      /* Empty catch blocks that deliberately swallow (localStorage access in
       * private windows, aborted fetches) must say so with a comment. */
      "no-empty": ["error", { allowEmptyCatch: false }],

      /* `cond ? a() : b()` as a statement is used throughout `tree-view.tsx`
       * and reads fine; the rule still catches genuinely dropped expressions. */
      "@typescript-eslint/no-unused-expressions": [
        "error",
        { allowShortCircuit: true, allowTernary: true },
      ],

      /* `lib/plot-ops.ts` prepends a literal U+FEFF byte-order mark to CSV
       * exports so Excel reads them as UTF-8. That is data, not stray
       * whitespace, and it lives in a template literal. */
      "no-irregular-whitespace": [
        "error",
        { skipStrings: true, skipTemplates: true },
      ],
    },
  },

  {
    /* Node-side config files. */
    files: ["*.config.{js,ts}", "vite.config.ts", "vitest.config.ts"],
    languageOptions: { globals: { ...globals.node } },
  },

  {
    /* Tests may reach for node globals and console. */
    files: ["**/__tests__/**/*.{ts,tsx}", "**/*.test.{ts,tsx}"],
    languageOptions: { globals: { ...globals.node } },
  },
);
