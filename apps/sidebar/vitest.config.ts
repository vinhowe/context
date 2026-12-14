import { resolve } from "node:path";
import { devReviewPlugin } from "@context/dev-review/vite";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [devReviewPlugin({ catalogPath: resolve(import.meta.dirname, "../../copy/catalog.toml") })],
  resolve: {
    alias: {
      $lib: resolve(import.meta.dirname, "src/renderer/src/lib"),
      $shared: resolve(import.meta.dirname, "src/shared"),
      $tests: resolve(import.meta.dirname, "tests"),
      $ghostty: resolve(import.meta.dirname, "../../vendor/t3code/apps/web/src/terminal/ghostty"),
    },
    dedupe: ["effect", "svelte"],
  },
  test: { include: ["src/**/*.test.ts", "tests/**/*.test.ts"], env: { TZ: "America/Denver" } },
});
