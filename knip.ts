// knip finds what nothing uses: files, exports, types, dependencies (`pnpm knip`). It reads the
// workspaces itself; this only names what it can't see: things run by path, not imported.
import type { KnipConfig } from "knip";

const config: KnipConfig = {
  ignoreBinaries: ["wrangler", "rustfmt"], // CLIs installed out-of-band or run via dlx
  workspaces: {
    ".": {
      // Real CLI/hook/test entrypoints only; helper modules under scripts/ and scripts/e2e/
      // must stay reachable from these entrypoints so knip catches dead scripts and exports.
      entry: [
        "scripts/add-icon.ts",
        "scripts/agent-feedback-context.ts",
        "scripts/agent-stop-check.ts",
        "scripts/cdp.ts",
        "scripts/check-{design,invariants}.ts",
        "scripts/export-canvas-icons.ts",
        "scripts/export-ipad-icons.ts",
        "scripts/export-ipad-tokens.ts",
        "scripts/format-staged.ts",
        "scripts/gen-canvas-bindings.ts",
        "scripts/ipad.ts",
        "scripts/migrate-antigravity-chats.ts",
        "scripts/migrate-desktop-sessions.ts",
        "scripts/perf-report.ts",
        "scripts/setup-worktree.ts",
        "scripts/verify-{canvas-web,html-in-canvas,render-parity}.ts",
        "scripts/**/*.test.ts",
      ],
      // Root holds repo scripts only (no production runtime); non-`!` project keeps scripts out of `--production`.
      project: ["scripts/**/*.ts"],
      // vendor: read-only upstream submodules; .svelte-check: incremental typecheck cache.
      ignore: ["**/vendor/**", "**/.svelte-check/**"],
      // Invoked as binaries by oxlint --type-aware and svelte-check --tsgo / tsgo.
      ignoreDependencies: ["oxlint", "oxlint-tsgolint", "@typescript/native-preview"],
    },
    "packages/agents": {
      // Opt-in real-binary T3 contract smoke test (`pnpm smoke:t3`).
      entry: ["src/desktop/contract.smoke.ts"],
    },
    "packages/context": {
      // Built separately via CONTEXT_SCRIPT=content in vite.config.ts.
      entry: ["src/content.ts!"],
    },
    "apps/canvas-web": {
      entry: ["src/lib/wasm/node-preload.ts"],
      // Built by `just build-wasm` (gitignored); typed in src/env.d.ts so JS-only worktrees stay green.
      ignoreUnresolved: [/^\$canvas-wasm$/],
    },
    "apps/sidebar": {
      // Production CLIs (`!`) and test-only perf entry; `src/**!` keeps `tests/**` out of `--production`.
      entry: ["tests/perf/check.ts", "src/report/{cli,crashes-cli}.ts!", "src/debug-mcp/{cli.ts,bridge.mjs}!"],
      project: ["src/**!", "tests/**"],
      // Resolved dynamically via nodeRequire.resolve("t3/package.json") in agents-backend.ts.
      ignoreDependencies: ["t3"],
    },
  },
};

export default config;
