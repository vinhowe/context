import { resolve } from "node:path";
import { devReviewPlugin } from "@context/dev-review/vite";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [devReviewPlugin({ catalogPath: resolve(import.meta.dirname, "../../copy/catalog.toml") })],
  resolve: {
    alias: {
      $shared: resolve(import.meta.dirname, "src/shared"),
      $ghostty: resolve(import.meta.dirname, "../../vendor/t3code/apps/web/src/terminal/ghostty"),
    },
    dedupe: ["effect", "svelte"],
  },
  test: { include: ["src/**/*.test.ts"], env: { TZ: "America/Denver" } },
});
