# `@context/dev-review`

Minimal, zero-CSS-dependency Vercel-style dev inspector, agent feedback pin queue, and optional Copy Provenance overlay for any **Svelte 5 + Vite** app.

## Drop-In Usage (2 Lines, No Tailwind Required)

1. **`vite.config.ts`**

```ts
import { devReviewPlugin } from "@context/dev-review/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    devReviewPlugin({
      feedbackPath: ".local/ui-feedback.json",
      // Optional: enable live Copy Provenance editing against a TOML catalog
      // catalogPath: "copy/catalog.toml",
    }),
  ],
});
```

2. **Root layout (`+layout.svelte` or `App.svelte`)**

```svelte
<script lang="ts">
  import { DevOverlay } from "@context/dev-review";
</script>

{#if import.meta.env.DEV}
  <DevOverlay />
{/if}
```

Toggle inspect with **Inspect** (bottom-right pill) or **`Alt+Shift+I`**, click any element to pin structured feedback with Svelte source `file:line` provenance into `.local/ui-feedback.json`, then either tell your agent _"address `.local/ui-feedback.json`"_ or click **Copy prompt**.
