import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { devReviewPlugin } from "@context/dev-review/vite";
import { sveltekit } from "@sveltejs/kit/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(here, "../..");

export default defineConfig({
  plugins: [
    tailwindcss(),
    devReviewPlugin({
      catalogPath: resolve(REPO_ROOT, "copy/catalog.toml"),
      feedbackPath: resolve(REPO_ROOT, ".local/ui-feedback.json"),
    }),
    sveltekit(),
  ],
  server: {
    allowedHosts: [".ts.net"],
    fs: {
      allow: [REPO_ROOT],
    },
  },
});
