<script lang="ts">
  import { DevOverlay, setCopyStore } from "@context/dev-review";
  import { onMount, type Snippet } from "svelte";
  import { copyStore } from "#lib/copy/store.svelte";
  import { canvasBuildCommit, createCanvasReviewTransport, reportCanvasDeployment } from "#lib/review-capture";
  import "../app.css";

  const { children }: { children: Snippet } = $props();
  const reviewTransport = createCanvasReviewTransport();
  const buildCommit = canvasBuildCommit();
  let showDevOverlay = $state(false);

  setCopyStore(copyStore);
  onMount(() => {
    if (buildCommit) reportCanvasDeployment(buildCommit);
    if (!import.meta.env.DEV) return;
    const mq = window.matchMedia("(min-width: 768px)");
    const sync = (): void => {
      showDevOverlay = mq.matches;
    };
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  });
</script>

{@render children()}

{#if import.meta.env.DEV && showDevOverlay}
  <DevOverlay app="canvas" commit={buildCommit} transport={reviewTransport} />
{/if}
