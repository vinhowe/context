<script lang="ts">
  import ShieldQuestion from "@lucide/svelte/icons/shield-question";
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

<div
  class="flex h-full w-full flex-col justify-between rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-xl"
>
  <div class="flex items-start gap-2">
    <ShieldQuestion class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
    <div class="min-w-0">
      <div class="truncate text-xs font-medium text-foreground">{prompt.origin}</div>
      <div class="mt-0.5 text-xs text-muted-foreground">{prompt.detail}</div>
    </div>
  </div>

  <div class="flex items-center justify-between gap-2 pt-2">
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
