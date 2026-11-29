// One strict lint config for the whole repo (`pnpm lint`): typescript-eslint's strict and
// stylistic type-checked sets, Svelte's recommended set, and a few rules that keep code honest.
// Complexity and size limits are separate (scripts/check-size.ts), fast enough for hooks.
import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import svelte from "eslint-plugin-svelte";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig(
  {
    ignores: [
      "**/node_modules/",
      "**/dist/",
      "**/out/",
      "**/build/",
      "**/release/",
      "**/.wrangler/",
      "**/.svelte-kit/",
      "crates/canvas-wasm/pkg/",
      "**/target/",
      "**/vendor/",
      "**/.claude/",
      // Generated: stock shadcn-svelte components, and Cloudflare's runtime types.
      "**/components/ui/",
      "**/worker-configuration.d.ts",
    ],
  },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  svelte.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: [".svelte"],
      },
    },
  },
  {
    files: ["**/*.svelte", "**/*.svelte.ts"],
    languageOptions: { parserOptions: { parser: tseslint.parser } },
  },
  {
    rules: {
      eqeqeq: ["error", "always", { null: "ignore" }],
      // `!!x` stays allowed: it narrows types, and Boolean(x) doesn't.
      "no-implicit-coercion": ["error", { boolean: false }],
      "prefer-const": "error",
      "@typescript-eslint/consistent-type-imports": ["error", { fixStyle: "inline-type-imports" }],
      "@typescript-eslint/switch-exhaustiveness-check": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" },
      ],
      // Numbers read fine in template strings; anything else must be made a string on purpose.
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
      // `onclick={() => doThing()}` in handlers, and `return reply(…)` as an early exit, are idioms.
      "@typescript-eslint/no-confusing-void-expression": [
        "error",
        { ignoreArrowShorthand: true, ignoreVoidReturningFunctions: true },
      ],
    },
  },
  {
    // The Svelte parser presents `{@render snippet()}` as a void expression used as a value, so
    // this rule would fire on every snippet render.
    files: ["**/*.svelte"],
    rules: { "@typescript-eslint/no-confusing-void-expression": "off" },
  },
  {
    // Code that runs directly in Node via native type stripping (hub, issues CLI, scripts, and the
    // sidebar's shared code used by the perf kit and gateway): no parameter properties.
    files: ["apps/sidebar/src/shared/**/*.ts", "hub/src/**/*.ts", "packages/issues/src/**/*.ts", "scripts/*.ts"],
    rules: { "@typescript-eslint/parameter-properties": "error" },
  },
  {
    // In tests, `x!` after a lookup is an assertion: if it's missing, the test fails right there.
    files: ["**/*.test.ts"],
    rules: { "@typescript-eslint/no-non-null-assertion": "off" },
  },
  {
    // Plain JavaScript (only tool config files remain): no type information to lint with.
    files: ["**/*.js", "**/*.mjs", "**/*.cjs"],
    extends: [tseslint.configs.disableTypeChecked],
  },
);
