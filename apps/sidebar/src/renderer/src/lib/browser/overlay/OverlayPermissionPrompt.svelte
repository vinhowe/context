<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, Icon } from "@context/ui";
  import type { BrowserOverlayAction, BrowserPermissionPrompt } from "$shared/browser-overlay";

  const {
    prompt,
    onAction,
  }: {
    prompt: BrowserPermissionPrompt;
    onAction: (action: BrowserOverlayAction) => void;
  } = $props();

  let remember = $state(true);

  function decide(decision: "allow" | "block"): void {
    onAction({ type: "permission-decide", requestId: prompt.requestId, decision, remember });
  }
</script>

<div class="flex items-start gap-2.5">
  <Icon name="shield-question" class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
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
