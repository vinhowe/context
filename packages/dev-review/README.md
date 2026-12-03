# `@context/dev-review`

Minimal Vercel-style dev inspector, agent feedback pin queue, and optional Copy Provenance components for **Svelte 5 + Vite** apps using Tailwind v4 and `@context/ui-theme`.

## Drop-In Usage

1. **CSS entrypoint (`app.css`)**

Ensure `@context/ui-theme/theme.css` is imported and Tailwind scans `@context/dev-review/src`:

```css
@import "tailwindcss";
@import "@context/ui-theme/theme.css";
@source "../../../packages/dev-review/src";
```

2. **`vite.config.ts`**

```ts
import { devReviewPlugin } from "@context/dev-review/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    devReviewPlugin({
      // Default: `<git-common-dir>/issues` (shared across worktrees via @context/issues)
      // Optional: enable live Copy Provenance editing against a TOML catalog
      // catalogPath: "copy/catalog.toml",
    }),
  ],
});
```

3. **Root layout (`+layout.svelte` or `App.svelte`)**

```svelte
<script lang="ts">
  import { DevOverlay } from "@context/dev-review";
</script>

{#if import.meta.env.DEV}
  <DevOverlay app="canvas" anchor="bottom-right" offset={{ x: 16, y: 16 }} />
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

The trigger renders as a compact circular button (anchored with `anchor` + `offset`, customizable via `class`, draggable anywhere with per-app persistence, double-click to reset). Click to expand or press **`Ctrl+Shift+I`** (`⌃⇧I` on macOS, outside text inputs) to toggle Inspect directly, click any element to file a structured issue with Svelte source `file:line` provenance into the worktree-shared `@context/issues` store (`.git/issues/ops.jsonl`), then inspect or claim it with `pnpm issue ready` or click **Copy prompt**.
