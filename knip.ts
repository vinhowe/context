// knip finds what nothing uses: files, exports, types, dependencies (`pnpm knip`). It reads the
// workspaces itself; this only names what it can't see: things run by path, not imported.
import type { KnipConfig } from "knip";

const config: KnipConfig = {
  ignore: [
    // Stock shadcn-svelte components: kept as generated.
    "**/components/ui/**",
    "apps/sidebar/src/renderer/src/lib/utils.ts",
  ],
  ignoreBinaries: ["codex"], // the Codex CLI, installed on neutron
  workspaces: {
    ".": {
      // Run by path: by hand, from hooks, and on photon (cdp.ts).
      entry: ["scripts/*.ts"],
      // A separate project with its own install and lockfile (Cloudflare Worker).
      ignore: ["email-worker/**"],
      // Spawned by scripts/check-size.ts from node_modules/.bin.
      ignoreDependencies: ["oxlint"],
    },
    server: {
      // mcp-bridge.ts is spawned per Codex run; smoke.ts is run by hand.
      entry: ["src/mcp-bridge.ts", "src/scheduler/smoke.ts"],
    },
    "apps/sidebar": {
      // The long-log check, run by path (tests/perf/check.ts says how); the hook the threads
      // gateway serves, run on other machines from the files themselves.
      entry: ["tests/perf/check.ts", "src/gateway/client/{hook,setup}.ts"],
    },
    "packages/widget-host": {
      // The widget host finds vault apps (apps/*/view.svelte) itself, and inlines base.css.
      entry: ["example-vault/apps/*/view.svelte", "base.css"],
    },
  },
};

export default config;
