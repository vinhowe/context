import { resolve } from "node:path";
import { devReviewPlugin } from "@context/dev-review/vite";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [devReviewPlugin({ catalogPath: resolve(__dirname, "../../copy/catalog.toml") })],
  resolve: { alias: { $shared: resolve(__dirname, "src/shared") }, dedupe: ["effect", "svelte"] },
  test: { include: ["src/**/*.test.ts"] },
});
