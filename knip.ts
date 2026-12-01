// knip finds what nothing uses: files, exports, types, dependencies (`pnpm knip`). It reads the
// workspaces itself; this only names what it can't see: things run by path, not imported.
import type { KnipConfig } from "knip";

const config: KnipConfig = {
  ignore: [
    // Stock shadcn-svelte components: kept as generated.
    "**/components/ui/**",
    "apps/sidebar/src/renderer/src/lib/utils.ts",
  ],
  ignoreBinaries: ["wrangler", "rustfmt"], // CLIs installed out-of-band or run via dlx
  workspaces: {
    ".": {
      // Real CLI/hook/test entrypoints only; helper modules under scripts/ and scripts/e2e/
      // must stay reachable from these entrypoints so knip catches dead scripts and exports.
      entry: [
        "scripts/cdp.ts",
        "scripts/check.ts",
        "scripts/check-{design,invariants,size}.ts",
        "scripts/format-staged.ts",
        "scripts/shot.ts",
        "scripts/verify-{canvas-e2e,canvas-web,html-in-canvas,render-parity,slice5-e2e}.ts",
        "scripts/**/*.test.ts",
      ],
      // vendor: read-only upstream submodules (any depth so .claude/worktrees/*/vendor is ignored too).
      ignore: ["**/vendor/**"],
      // Spawned by scripts/check-size.ts from node_modules/.bin.
      ignoreDependencies: ["oxlint"],
    },
    "packages/context": {
      // Built separately via CONTEXT_SCRIPT=content|watch in vite.config.ts.
      entry: ["src/content.ts", "src/watch.ts"],
    },
    "apps/canvas-web": {
      // Built by `just build-wasm` (gitignored); typed in src/env.d.ts so JS-only worktrees stay green.
      ignoreUnresolved: [/^\$canvas-wasm$/],
    },
    "apps/sidebar": {
      // The long-log check, run by path (tests/perf/check.ts says how); the hook the threads
      // gateway serves, run on other machines from the files themselves.
      entry: ["tests/perf/check.ts", "src/gateway/client/{hook,setup}.ts"],
      // Resolved dynamically via nodeRequire.resolve("t3/package.json") in agents-backend.ts.
      ignoreDependencies: ["t3"],
    },
  },
};

export default config;
