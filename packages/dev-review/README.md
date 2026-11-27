# `@context/dev-review`

Minimal, zero-CSS-dependency Vercel-style dev inspector, agent feedback pin queue, and optional Copy Provenance components for any **Svelte 5 + Vite** app.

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

### Optional Copy Provenance (`<Copy>` + `copyText`)

In your root layout, construct a store from `virtual:copy-catalog` and register it with Svelte context:

```svelte
<script lang="ts">
  import { initialCatalog } from "virtual:copy-catalog";
  import { createCopyStore, DevOverlay, setCopyStore } from "@context/dev-review";

  setCopyStore(createCopyStore(initialCatalog));
</script>

{#if import.meta.env.DEV}
  <DevOverlay />
{/if}
```

Then render copy with `<Copy id="app.title" />`, or resolve plain strings for HTML attributes (`title`, `placeholder`, `<option>`) with `copyText(getCopyStore(), "palette.placeholder").text`.

Toggle inspect with **Inspect** (bottom-right pill, draggable via its grip handle or positioned with `pillCorner="top-right" | "top-left" | "bottom-left" | "bottom-right"`, double-click grip to reset) or **`Alt+Shift+I`**, click any element to pin structured feedback with Svelte source `file:line` provenance into `.local/ui-feedback.json`, then either tell your agent _"address `.local/ui-feedback.json`"_ or click **Copy prompt**.
