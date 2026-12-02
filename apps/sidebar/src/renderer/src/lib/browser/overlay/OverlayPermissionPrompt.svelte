<script lang="ts">
  import ShieldQuestion from "@lucide/svelte/icons/shield-question";
  import {
    clampPopoverPosition,
    OVERLAY_META,
    type BrowserOverlayAction,
    type BrowserPermissionPrompt,
    type OverlayRect,
  } from "$shared/browser-overlay";

  const {
    anchor,
    prompt,
    onAction,
  }: {
    anchor: OverlayRect;
    prompt: BrowserPermissionPrompt;
    onAction: (action: BrowserOverlayAction) => void;
  } = $props();

  let remember = $state(true);

  const pos = $derived(
    clampPopoverPosition(anchor, OVERLAY_META.permission.width, {
      width: window.innerWidth,
      height: window.innerHeight,
    }),
  );

  function decide(decision: "allow" | "block"): void {
    onAction({ type: "permission-decide", requestId: prompt.requestId, decision, remember });
  }
</script>

<div
  class="fixed inset-0 z-50"
  role="presentation"
  data-modal-dialog="true"
  onpointerdown={(e) => {
    if (e.target === e.currentTarget) onAction({ type: "dismiss" });
  }}
>
  <div
    class="fixed flex w-85 flex-col justify-between gap-2 rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-xl"
    style={`left: ${pos.left}px; top: ${pos.top}px;`}
  >
    <div class="flex items-start gap-2">
      <ShieldQuestion class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div class="min-w-0">
        <div class="truncate text-xs font-medium text-foreground">{prompt.origin}</div>
        <div class="mt-0.5 text-xs text-muted-foreground">{prompt.detail}</div>
      </div>
    </div>

    <div class="flex items-center justify-between gap-2 pt-1">
      <label class="flex items-center gap-1.5 text-2xs text-muted-foreground">
        <input type="checkbox" bind:checked={remember} class="rounded border-border" />
        <span>Remember</span>
      </label>
      <div class="flex items-center gap-1.5">
        <button
          type="button"
          class="h-7 rounded-md border border-border px-2.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          onclick={() => decide("block")}
        >
          Block
        </button>
        <button
          type="button"
          class="h-7 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:opacity-90"
          onclick={() => decide("allow")}
        >
          Allow
        </button>
      </div>
    </div>
  </div>
</div>
