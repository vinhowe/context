import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { devReviewPlugin } from "@context/dev-review/vite";
import { defineConfig } from "electron-vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";

const shared = resolve(__dirname, "src/shared");
const catalogPath = resolve(__dirname, "../../copy/catalog.toml");
const buildCommit = (() => {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: resolve(__dirname, "../.."),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
})();

export default defineConfig({
  main: {
    define: { __BUILD_COMMIT__: JSON.stringify(buildCommit) },
    resolve: { alias: { $shared: shared }, dedupe: ["effect"] },
    build: {
      externalizeDeps: { exclude: ["@context/agents", "@context/issues"] },
      rolldownOptions: { input: resolve(__dirname, "src/main/index.ts") },
    },
  },
  preload: {
    resolve: { alias: { $shared: shared } },
    build: {
      externalizeDeps: true,
      rolldownOptions: {
        input: {
          index: resolve(__dirname, "src/preload/index.ts"),
        },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, "src/renderer"),
    define: { __BUILD_COMMIT__: JSON.stringify(buildCommit) },
    resolve: {
      alias: { $lib: resolve(__dirname, "src/renderer/src/lib"), $shared: shared },
      dedupe: ["effect", "svelte"],
    },
    // Unminified, so stacks in the diagnostics log are readable.
    build: { minify: false, rolldownOptions: { input: resolve(__dirname, "src/renderer/index.html") } },
    plugins: [tailwindcss(), devReviewPlugin({ catalogPath }), svelte()],
  },
});
