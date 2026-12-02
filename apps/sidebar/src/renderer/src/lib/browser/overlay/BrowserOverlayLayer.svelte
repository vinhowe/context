<script lang="ts">
  import { assertNeverOverlay, type BrowserOverlayAction } from "$shared/browser-overlay";
  import type { BrowserStore } from "../browser.svelte";
  import OverlayBasicAuth from "./OverlayBasicAuth.svelte";
  import OverlayDisplayMedia from "./OverlayDisplayMedia.svelte";
  import OverlayDownloads from "./OverlayDownloads.svelte";
  import OverlayPermissionPrompt from "./OverlayPermissionPrompt.svelte";
  import OverlaySiteInfo from "./OverlaySiteInfo.svelte";

  const { store }: { store: BrowserStore } = $props();

  const spec = $derived(store.overlay);

  function dispatch(action: BrowserOverlayAction): void {
    store.overlayAction(action);
  }

  // Compile-time exhaustiveness guard: adding a new BrowserOverlaySpec kind without updating this file fails typecheck.
  const isKnownKind = $derived.by((): boolean => {
    switch (spec.kind) {
      case "none":
      case "basic-auth":
      case "display-media":
      case "downloads":
      case "site-info":
      case "permission":
        return true;
      default:
        return assertNeverOverlay(spec);
    }
  });

  function onKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape" && spec.kind !== "none") {
      event.preventDefault();
      event.stopPropagation();
      dispatch({ type: "dismiss" });
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

{#if isKnownKind && spec.kind === "basic-auth"}
  <OverlayBasicAuth requestId={spec.requestId} host={spec.host} realm={spec.realm} onAction={dispatch} />
{:else if spec.kind === "display-media"}
  <OverlayDisplayMedia
    requestId={spec.requestId}
    items={spec.items}
    desktopError={spec.desktopError}
    onAction={dispatch}
  />
{:else if spec.kind === "downloads"}
  <OverlayDownloads anchor={spec.anchor} downloads={store.snapshot.downloads} onAction={dispatch} />
{:else if spec.kind === "site-info"}
  <OverlaySiteInfo anchor={spec.anchor} info={spec.info} onAction={dispatch} />
{:else if spec.kind === "permission"}
  <OverlayPermissionPrompt anchor={spec.anchor} prompt={spec.prompt} onAction={dispatch} />
{/if}
