import { execFileSync } from "node:child_process";
import * as NodeURL from "node:url";

import { devReviewPlugin } from "@context/dev-review/vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { DEV_PROXIED_PATH_PREFIXES } from "@t3tools/shared/devProxy";
import { defineConfig } from "vitest/config";

// The T3 server this UI talks to. Its API and socket are proxied so the page and the server share
// an origin, which is what the server's cookie session expects.
const server = process.env.T3_SERVER_URL ?? "http://127.0.0.1:13773";
const issuesHub = process.env.CONTEXT_HUB_URL ?? process.env.NOTE_HUB_URL ?? "http://127.0.0.1:9330";

// Where browsers reach this dev server, when that is not the page's own origin: the desktop app
// shows the page under its t3code-dev:// scheme, so hot reload must be told the real address.
const publicUrl = process.env.AGENTS_PUBLIC_URL ? new URL(process.env.AGENTS_PUBLIC_URL) : null;

const repoRoot = NodeURL.fileURLToPath(new URL("../..", import.meta.url));
const readGit = (args: string[]): string => {
  try {
    return execFileSync("git", args, {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
};
const firstNonEmpty = (...values: (string | undefined)[]): string => {
  for (const v of values) {
    const trimmed = v?.trim();
    if (trimmed) return trimmed;
  }
  return "";
};
const buildCommit = firstNonEmpty(process.env.BUILD_COMMIT, readGit(["rev-parse", "HEAD"]));
const buildBranch = firstNonEmpty(
  process.env.BUILD_BRANCH,
  readGit(["symbolic-ref", "--short", "HEAD"]),
  readGit(["rev-parse", "--abbrev-ref", "HEAD"]),
);
const buildDirty =
  process.env.BUILD_DIRTY !== undefined
    ? process.env.BUILD_DIRTY.trim() === "1"
    : readGit(["status", "--porcelain"]).length > 0;

export default defineConfig({
  ...(process.env.T3_SMOKE === "1"
    ? {
        test: {
          include: ["src/desktop/contract.smoke.ts"],
          testTimeout: 60_000,
          hookTimeout: 30_000,
        },
      }
    : {
        test: {
          setupFiles: ["./src/test/fixtures.ts"],
        },
      }),
  define: {
    __BUILD_COMMIT__: JSON.stringify(buildCommit),
    __BUILD_BRANCH__: JSON.stringify(buildBranch),
    __BUILD_DIRTY__: JSON.stringify(buildDirty),
  },
  plugins: [
    tailwindcss(),
    // The repo's copy catalog (virtual:copy-catalog) and, in dev, the inspector's feedback pins.
    devReviewPlugin({
      catalogPath: `${repoRoot}copy/catalog.toml`,
    }),
    svelte(),
  ],
  resolve: {
    alias: {
      $lib: NodeURL.fileURLToPath(new URL("./src/lib", import.meta.url)),
      $ghostty: NodeURL.fileURLToPath(new URL("../../vendor/t3code/apps/web/src/terminal/ghostty", import.meta.url)),
      "@t3tools/shared/keybindings": NodeURL.fileURLToPath(
        new URL("../../vendor/t3code/packages/shared/src/keybindings.ts", import.meta.url),
      ),
    },
    // T3's packages (vendor/t3code) bring their own effect; one copy runs, note-agent's.
    dedupe: ["effect"],
  },
  server: {
    port: Number(process.env.PORT ?? 5833),
    strictPort: true,
    // Reached through `tailscale serve` from another machine (fork/lite-share.sh).
    allowedHosts: [".ts.net"],
    ...(publicUrl
      ? {
          ws: {
            protocol: publicUrl.protocol === "https:" ? "wss" : "ws",
            host: publicUrl.hostname,
            clientPort: Number(publicUrl.port || (publicUrl.protocol === "https:" ? 443 : 80)),
          },
        }
      : {}),
    proxy: {
      ...Object.fromEntries(
        DEV_PROXIED_PATH_PREFIXES.map((prefix) => [
          prefix,
          // As T3's own web app does at the pinned tag: keep the client's Host, since cookie origin
          // checks and DPoP proofs compare against it.
          { target: server, changeOrigin: false, ws: prefix === "/ws" || prefix === "/api" },
        ]),
      ),
      "/issues": { target: issuesHub, changeOrigin: true },
    },
  },
});
