<script lang="ts">
  import { onMount } from "svelte";
  import type { BrowserDownloadSummary } from "$shared/browser-ipc";
  import { assertNeverOverlay, type BrowserOverlayAction, type BrowserOverlaySpec } from "$shared/browser-overlay";
  import OverlayBasicAuth from "./OverlayBasicAuth.svelte";
  import OverlayDisplayMedia from "./OverlayDisplayMedia.svelte";
  import OverlayDownloads from "./OverlayDownloads.svelte";
  import OverlayPermissionPrompt from "./OverlayPermissionPrompt.svelte";
  import OverlaySiteInfo from "./OverlaySiteInfo.svelte";

  let spec = $state<BrowserOverlaySpec>({ kind: "none" });
  let downloads = $state<readonly BrowserDownloadSummary[]>([]);

  function dispatch(action: BrowserOverlayAction): void {
    void window.sidebar.browser.overlayAction(action);
  }

  function dismiss(): void {
    dispatch({ type: "dismiss" });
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

  onMount(() => {
    document.documentElement.classList.add("browser-overlay-root");
    document.body.classList.add("browser-overlay-root");
    void window.sidebar.browser.getOverlayState().then((initial) => {
      spec = initial.spec;
      downloads = initial.downloads;
    });
    const unsub = window.sidebar.browser.onOverlayState((next) => {
      spec = next.spec;
      downloads = next.downloads;
    });
    return () => {
      unsub();
      document.documentElement.classList.remove("browser-overlay-root");
      document.body.classList.remove("browser-overlay-root");
    };
  });

  function onKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape" && spec.kind !== "none") {
      event.preventDefault();
      dismiss();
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
  <OverlayDownloads anchor={spec.anchor} {downloads} onAction={dispatch} />
{:else if spec.kind === "site-info"}
  <OverlaySiteInfo anchor={spec.anchor} info={spec.info} onAction={dispatch} />
{:else if spec.kind === "permission"}
  <OverlayPermissionPrompt prompt={spec.prompt} onAction={dispatch} />
{/if}
