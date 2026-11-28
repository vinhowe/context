<script lang="ts">
  import { DevOverlay, setCopyStore } from "@context/dev-review";
  import { onMount, type Snippet } from "svelte";
  import { copyStore } from "#lib/copy/store.svelte";
  import { canvasBuildCommit, createCanvasReviewTransport, reportCanvasDeployment } from "#lib/review-capture";
  import "../app.css";

  const { children }: { children: Snippet } = $props();
  const reviewTransport = createCanvasReviewTransport();
  const buildCommit = canvasBuildCommit();

  setCopyStore(copyStore);
  onMount(() => {
    if (buildCommit) reportCanvasDeployment(buildCommit);
  });
</script>

{@render children()}

{#if import.meta.env.DEV}
  <DevOverlay
    app="canvas"
    commit={buildCommit}
    transport={reviewTransport}
    class="max-md:!top-[3.875rem] max-md:!right-3 max-md:!bottom-auto"
  />
{/if}
