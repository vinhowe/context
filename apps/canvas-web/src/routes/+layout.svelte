<script lang="ts">
  import { DevOverlay, setCopyStore } from "@context/dev-review";
  import { onMount, type Snippet } from "svelte";
  import { copyStore } from "#lib/copy/store.svelte";
  import { attachViewportZoomGuard } from "#lib/viewport-zoom-guard";
  import {
    canvasBuildBranch,
    canvasBuildCommit,
    canvasBuildDirty,
    createCanvasReviewTransport,
    reportCanvasDeployment,
  } from "#lib/review-capture";
  import "../app.css";

  const { children }: { children: Snippet } = $props();
  const reviewTransport = createCanvasReviewTransport();
  const buildCommit = canvasBuildCommit();
  const buildBranch = canvasBuildBranch();
  const buildDirty = canvasBuildDirty();

  let isNarrowViewport = $state(false);
  let hasPerfHudRow = $state(true);
  let isShortViewport = $state(false);

  const devPillAnchor = $derived(isNarrowViewport ? ("top-right" as const) : ("bottom-right" as const));
  const devPillOffset = $derived(
    isNarrowViewport
      ? hasPerfHudRow
        ? { x: 16, y: isShortViewport ? 96 : 106 }
        : { x: 12, y: isShortViewport ? 52 : 58 }
      : undefined,
  );

  setCopyStore(copyStore);
  onMount(() => {
    const disposeZoomGuard = attachViewportZoomGuard();
    if (buildCommit) reportCanvasDeployment(buildCommit, buildBranch);
    const narrowQuery = window.matchMedia("(max-width: 63.99rem)");
    const perfHudQuery = window.matchMedia("(min-width: 40rem)");
    const shortQuery = window.matchMedia("(max-height: 520px)");
    const syncViewport = (): void => {
      isNarrowViewport = narrowQuery.matches;
      hasPerfHudRow = perfHudQuery.matches;
      isShortViewport = shortQuery.matches;
    };
    syncViewport();
    narrowQuery.addEventListener("change", syncViewport);
    perfHudQuery.addEventListener("change", syncViewport);
    shortQuery.addEventListener("change", syncViewport);
    return () => {
      disposeZoomGuard();
      narrowQuery.removeEventListener("change", syncViewport);
      perfHudQuery.removeEventListener("change", syncViewport);
      shortQuery.removeEventListener("change", syncViewport);
    };
  });
</script>

{@render children()}

{#if import.meta.env.DEV}
  <DevOverlay
    app="canvas"
    branch={buildBranch}
    commit={buildCommit}
    dirty={buildDirty}
    transport={reviewTransport}
    anchor={devPillAnchor}
    offset={devPillOffset}
  />
{/if}
