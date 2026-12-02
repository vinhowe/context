// Svelte lint config (`pnpm lint:svelte`): eslint-plugin-svelte + typescript-eslint strict/stylistic
// type-checked rules for `.svelte` and `.svelte.ts` files. Plain `.ts`/`.js` files are linted by
// type-aware oxlint (`.oxlintrc.json`, `pnpm lint:ts`); complexity/size live in scripts/check-size.ts.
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
    // Pure shared sidebar domain modules stay platform-agnostic (inject OS/platform instead).
    files: ["apps/sidebar/src/shared/**/*.ts"],
    rules: {
      "no-restricted-properties": [
        "error",
        {
          object: "process",
          property: "platform",
          message: "Do not read process.platform in shared domain code; inject platform explicitly.",
        },
        {
          object: "process",
          property: "arch",
          message: "Do not read process.arch in shared domain code; inject architecture explicitly.",
        },
      ],
    },
  },
  {
    // Sidebar renderer shares one ResizeObserver singleton (lib/resize.ts).
    files: ["apps/sidebar/src/renderer/**/*.{ts,svelte}"],
    ignores: ["apps/sidebar/src/renderer/src/lib/resize.ts"],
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
    // Agents UI components only reach upstream T3 client-runtime via lib/t3.ts and lib/machines.ts.
    files: ["packages/agents/src/components/**/*.{ts,svelte}"],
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
          patterns: [
            {
              group: ["**/apps/*/src/*", "**/apps/*/src/**"],
              message:
                "Do not import private app internals directly; extract shared code to a @context/* workspace package.",
            },
            {
              group: ["**/packages/*/src/*", "**/packages/*/src/**"],
              message: "Import workspace packages through their public @context/* entrypoints rather than src/ paths.",
            },
            {
              group: ["**/hub/src/*", "**/hub/src/**"],
              message: "Do not import hub internals directly outside sidebar hub integration tests.",
            },
          ],
        },
      ],
    },
  },
  {
    // Code that runs directly in Node via native type stripping (hub, issues CLI, scripts, and the
    // sidebar's shared code used by the perf kit and gateway): no parameter properties.
    files: ["apps/sidebar/src/shared/**/*.ts", "hub/src/**/*.ts", "packages/issues/src/**/*.ts", "scripts/**/*.ts"],
    rules: { "@typescript-eslint/parameter-properties": "error" },
  },
  {
    // In tests, `x!` after a lookup is an assertion: if it's missing, the test fails right there.
    files: ["**/*.test.ts"],
    rules: { "@typescript-eslint/no-non-null-assertion": "off" },
  },
  {
    // Module boundaries: workspaces import each other through package exports (@context/*),
    // never via relative paths into another app/package's private src/ internals.
    files: ["apps/**/*.{ts,svelte}", "packages/**/*.{ts,svelte}", "hub/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/apps/*/src/*", "**/apps/*/src/**"],
              message:
                "Do not import private app internals directly; extract shared code to a @context/* workspace package.",
            },
            {
              group: ["**/packages/*/src/*", "**/packages/*/src/**"],
              message: "Import workspace packages through their public @context/* entrypoints rather than src/ paths.",
            },
            {
              group: ["**/hub/src/*", "**/hub/src/**"],
              message: "Do not import hub internals directly outside sidebar hub integration tests.",
            },
          ],
        },
      ],
    },
  },
  {
    // Legacy exception: the Chrome extension (packages/context) still reaches directly into
    // apps/sidebar/src/{shared,preload} until those contracts move into a shared @context/* package.
    files: [
      "packages/context/src/background.ts",
      "packages/context/src/watching.ts",
      "packages/context/src/pane/api.ts",
    ],
    rules: { "no-restricted-imports": "off" },
  },
  {
    // Sidebar integration tests spin up an in-process Hub directly.
    files: ["apps/sidebar/src/**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/apps/*/src/*", "**/apps/*/src/**"],
              message:
                "Do not import private app internals directly; extract shared code to a @context/* workspace package.",
            },
            {
              group: ["**/packages/*/src/*", "**/packages/*/src/**"],
              message: "Import workspace packages through their public @context/* entrypoints rather than src/ paths.",
            },
          ],
        },
      ],
    },
  },
  {
    // Plain JavaScript (only tool config files remain): no type information to lint with.
    files: ["**/*.js", "**/*.mjs", "**/*.cjs"],
    extends: [tseslint.configs.disableTypeChecked],
  },
);
