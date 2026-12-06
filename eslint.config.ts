// Svelte lint config (`pnpm lint:svelte`): eslint-plugin-svelte + typescript-eslint strict/stylistic
// type-checked rules for `.svelte` and `.svelte.ts` files. Plain `.ts`/`.js` files are linted by
// type-aware oxlint (`.oxlintrc.json`, `pnpm lint:ts`); complexity/size live in scripts/check-size.ts.
import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import svelte from "eslint-plugin-svelte";
import globals from "globals";
import tseslint from "typescript-eslint";

const BOUNDARY_IMPORT_PATTERNS = [
  {
    group: ["**/apps/*/src/*", "**/apps/*/src/**"],
    message: "Do not import private app internals directly; extract shared code to a @context/* workspace package.",
  },
  {
    group: ["**/packages/*/src/*", "**/packages/*/src/**"],
    message: "Import workspace packages through their public @context/* entrypoints rather than src/ paths.",
  },
  {
    group: ["**/hub/src/*", "**/hub/src/**"],
    message: "Do not import hub internals directly outside sidebar hub integration tests.",
  },
];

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
      "**/.svelte-check/",
      "crates/canvas-wasm/pkg/",
      "**/target/",
      "**/vendor/",
      "**/.claude/",
      // Generated Cloudflare runtime types.
      "**/worker-configuration.d.ts",
      // Non-Svelte JS/TS files are linted by type-aware oxlint (.oxlintrc.json).
      "**/*.js",
      "**/*.mjs",
      "**/*.cjs",
      "**/*.ts",
      "!**/*.svelte.ts",
    ],
  },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  svelte.configs.recommended,
  {
    linterOptions: {
      reportUnusedDisableDirectives: "error",
    },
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
    rules: {
      "@typescript-eslint/no-confusing-void-expression": "off",
      "svelte/prefer-derived-over-derived-by": "error",
      "svelte/no-target-blank": "error",
    },
  },
  {
    // Sidebar renderer shares one ResizeObserver singleton (lib/resize.ts).
    files: ["apps/sidebar/src/renderer/**/*.{svelte,svelte.ts}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "NewExpression[callee.name='ResizeObserver']",
          message: "Use the shared observeResize() singleton from $lib/resize instead of new ResizeObserver().",
        },
      ],
    },
  },
  {
    // Module boundaries: workspaces import each other through package exports (@context/*),
    // never via relative paths into another app/package's private src/ internals.
    files: ["apps/**/*.{svelte,svelte.ts}", "packages/**/*.{svelte,svelte.ts}"],
    rules: {
      "no-restricted-imports": ["error", { patterns: BOUNDARY_IMPORT_PATTERNS }],
    },
  },
  {
    // Agents UI components only reach upstream T3 client-runtime via lib/t3.ts and lib/machines.ts.
    files: ["packages/agents/src/components/**/*.{svelte,svelte.ts}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@t3tools/client-runtime",
              message:
                "Import upstream T3 client-runtime through lib/t3.ts or lib/machines.ts so breakage stays isolated.",
            },
            {
              name: "@t3tools/shared",
              message: "Keep @t3tools/shared imports inside lib/ adapters rather than UI components.",
            },
            {
              name: "@t3tools/ssh",
              message: "Keep @t3tools/ssh imports inside lib/ adapters rather than UI components.",
            },
          ],
          patterns: BOUNDARY_IMPORT_PATTERNS,
        },
      ],
    },
  },
);
