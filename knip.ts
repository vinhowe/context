// knip finds what nothing uses: files, exports, types, dependencies (`pnpm knip`). It reads the
// workspaces itself; this only names what it can't see: things run by path, not imported.
import type { KnipConfig } from "knip";

const config: KnipConfig = {
  ignore: [
    // Stock shadcn-svelte components: kept as generated.
    "**/components/ui/**",
    "apps/sidebar/src/renderer/src/lib/utils.ts",
  ],
  ignoreBinaries: ["codex", "wrangler"], // CLIs installed out-of-band or run via dlx
  workspaces: {
    ".": {
      // Run by path: by hand, from hooks, and on photon (cdp.ts).
      entry: ["scripts/*.ts"],
      // vendor: read-only upstream submodules (any depth so .claude/worktrees/*/vendor is ignored too).
      ignore: ["**/vendor/**"],
      // Spawned by scripts/check-size.ts from node_modules/.bin.
      ignoreDependencies: ["oxlint"],
    },
    "apps/canvas-web": {
      // Built by `just build-wasm` (gitignored); typed in src/env.d.ts so JS-only worktrees stay green.
      ignoreUnresolved: [/^\$canvas-wasm$/],
    },
    server: {
      // mcp-bridge.ts is spawned per Codex run.
      entry: ["src/mcp-bridge.ts"],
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
