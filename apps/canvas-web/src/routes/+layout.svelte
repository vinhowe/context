<script lang="ts">
  import { DevOverlay, setCopyStore } from "@context/dev-review";
  import type { Snippet } from "svelte";
  import { copyStore } from "#lib/copy/store.svelte";
  import { createCanvasReviewTransport } from "#lib/review-capture";
  import "../app.css";

  const { children }: { children: Snippet } = $props();
  const reviewTransport = createCanvasReviewTransport();

  setCopyStore(copyStore);
</script>

{@render children()}

{#if import.meta.env.DEV}
  <DevOverlay app="canvas" commit={__BUILD_COMMIT__ || undefined} transport={reviewTransport} />
{/if}
