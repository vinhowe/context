<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button } from "@context/ui";
  import ShieldQuestion from "@lucide/svelte/icons/shield-question";
  import {
    clampPopoverPosition,
    OVERLAY_META,
    type BrowserOverlayAction,
    type BrowserPermissionPrompt,
    type OverlayRect,
  } from "$shared/browser-overlay";
  import { copyPlain } from "../../copy";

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
    role="dialog"
    aria-label={copyPlain("browser.permission.title")}
    tabindex={-1}
    class="fixed flex w-85 flex-col justify-between gap-3 rounded-popover border border-border bg-popover p-3 text-popover-foreground shadow-xl outline-none"
    style={`left: ${pos.left}px; top: ${pos.top}px;`}
  >
    <div class="flex items-start gap-2.5">
      <ShieldQuestion class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div class="min-w-0">
        <div class="truncate text-xs font-medium text-foreground">{prompt.origin}</div>
        <div class="mt-0.5 text-xs text-muted-foreground">{prompt.detail}</div>
      </div>
    </div>

    <div class="flex items-center justify-between gap-2">
      <label class="flex cursor-pointer items-center gap-1.5 text-2xs text-muted-foreground select-none">
        <input type="checkbox" bind:checked={remember} class="accent-primary" />
        <Copy id="browser.permission.remember" />
      </label>
      <div class="flex items-center gap-1.5">
        <Button variant="outline" size="default" onclick={() => decide("block")}>
          <Copy id="browser.permission.block" />
        </Button>
        <Button variant="default" size="default" onclick={() => decide("allow")}>
          <Copy id="browser.permission.allow" />
        </Button>
      </div>
    </div>
  </div>
</div>
