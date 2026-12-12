<script lang="ts">
  import { FloatingSurface } from "@context/ui";
  import {
    assertNeverOverlay,
    clampPopoverPosition,
    OVERLAY_META,
    type BrowserOverlayAction,
    type BrowserOverlaySpec,
  } from "$shared/browser-overlay";
  import { copyPlain } from "../../copy";
  import type { BrowserStore } from "../browser.svelte";
  import OverlayBasicAuth from "./OverlayBasicAuth.svelte";
  import OverlayChromeImport from "./OverlayChromeImport.svelte";
  import OverlayDisplayMedia from "./OverlayDisplayMedia.svelte";
  import OverlayDownloads from "./OverlayDownloads.svelte";
  import OverlayExtensions from "./OverlayExtensions.svelte";
  import OverlayHistory from "./OverlayHistory.svelte";
  import OverlayPermissionPrompt from "./OverlayPermissionPrompt.svelte";
  import OverlaySiteInfo from "./OverlaySiteInfo.svelte";

  const { store, onOpenExtensions }: { store: BrowserStore; onOpenExtensions?: (() => void) | undefined } = $props();

  const spec = $derived(store.overlay);

  type ActiveOverlaySpec = Exclude<BrowserOverlaySpec, { kind: "none" }>;

  const SURFACE_CLASS: Record<ActiveOverlaySpec["kind"], string> = {
    "basic-auth": "w-full max-w-sm outline-none",
    "display-media": "flex max-h-full w-full max-w-2xl flex-col overflow-hidden p-0 outline-none",
    "chrome-import": "flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden p-0 outline-none",
    history: "flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden p-0 outline-none",
    downloads: "fixed flex w-90 flex-col gap-2.5 outline-none",
    extensions: "fixed flex w-80 flex-col gap-2 outline-none",
    "site-info": "fixed flex w-80 flex-col gap-3 outline-none",
    permission: "fixed flex w-85 flex-col justify-between gap-3 outline-none",
  };

  function dispatch(action: BrowserOverlayAction): void {
    void store.api.overlayAction(action);
  }

  // Compile-time exhaustiveness guard: adding a new BrowserOverlaySpec kind without updating this file fails typecheck.
  function overlayLabel(active: ActiveOverlaySpec): string {
    switch (active.kind) {
      case "basic-auth":
        return copyPlain("browser.auth.title", { host: active.host });
      case "display-media":
        return copyPlain("browser.share.title");
      case "chrome-import":
        return copyPlain("browser.chrome_import.title");
      case "history":
        return copyPlain("browser.history.title");
      case "downloads":
        return copyPlain("browser.downloads.title");
      case "extensions":
        return copyPlain("browser.extensions.menu_title");
      case "site-info":
        return copyPlain("browser.site_info.title");
      case "permission":
        return copyPlain("browser.permission.title");
      default:
        return assertNeverOverlay(active);
    }
  }

  function dismissBackdrop(active: ActiveOverlaySpec): void {
    if (active.kind === "basic-auth") dispatch({ type: "basic-auth-cancel", requestId: active.requestId });
    else if (active.kind === "display-media")
      dispatch({ type: "display-media", requestId: active.requestId, pick: null });
    else dispatch({ type: "dismiss" });
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape" && spec.kind !== "none") {
      event.preventDefault();
      event.stopPropagation();
      dispatch({ type: "dismiss" });
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

{#if spec.kind !== "none"}
  {@const anchored =
    spec.kind === "downloads" || spec.kind === "extensions" || spec.kind === "site-info" || spec.kind === "permission"}
  {@const label = overlayLabel(spec)}
  {@const pos = anchored
    ? clampPopoverPosition(spec.anchor, OVERLAY_META[spec.kind].width, {
        width: window.innerWidth,
        height: window.innerHeight,
      })
    : null}
  <div
    class={anchored ? "fixed inset-0 z-50" : "fixed inset-0 z-50 grid place-items-center bg-background/55 p-4"}
    role="presentation"
    data-modal-dialog="true"
    onpointerdown={(e) => {
      if (e.target === e.currentTarget) dismissBackdrop(spec);
    }}
  >
    <FloatingSurface
      kind="dialog"
      role="dialog"
      aria-modal={anchored ? undefined : true}
      aria-label={label}
      tabindex={-1}
      class={SURFACE_CLASS[spec.kind]}
      style={pos ? `left: ${pos.left}px; top: ${pos.top}px;` : undefined}
    >
      {#if spec.kind === "basic-auth"}
        <OverlayBasicAuth requestId={spec.requestId} host={spec.host} realm={spec.realm} onAction={dispatch} />
      {:else if spec.kind === "display-media"}
        <OverlayDisplayMedia
          requestId={spec.requestId}
          items={spec.items}
          desktopError={spec.desktopError}
          onAction={dispatch}
        />
      {:else if spec.kind === "chrome-import"}
        <OverlayChromeImport {store} onClose={() => dispatch({ type: "dismiss" })} />
      {:else if spec.kind === "history"}
        <OverlayHistory {store} onClose={() => dispatch({ type: "dismiss" })} />
      {:else if spec.kind === "downloads"}
        <OverlayDownloads downloads={store.snapshot.downloads} onAction={dispatch} />
      {:else if spec.kind === "extensions"}
        <OverlayExtensions
          {store}
          anchor={spec.anchor}
          onDismiss={() => dispatch({ type: "dismiss" })}
          onManageExtensions={onOpenExtensions}
        />
      {:else if spec.kind === "site-info"}
        <OverlaySiteInfo info={spec.info} onAction={dispatch} />
      {:else}
        <OverlayPermissionPrompt prompt={spec.prompt} onAction={dispatch} />
      {/if}
    </FloatingSurface>
  </div>
{/if}
