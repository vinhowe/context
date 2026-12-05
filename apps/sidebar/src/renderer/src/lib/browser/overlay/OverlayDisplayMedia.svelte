<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, Icon, cn } from "@context/ui";
  import type { BrowserOverlayAction, DisplayMediaItem } from "$shared/browser-overlay";

  const {
    requestId,
    items,
    desktopError,
    onAction,
  }: {
    requestId: string;
    items: readonly DisplayMediaItem[];
    desktopError: string;
    onAction: (action: BrowserOverlayAction) => void;
  } = $props();

  type Kind = "tab" | "window" | "screen";
  const KINDS: readonly Kind[] = ["tab", "window", "screen"];

  let activeKind = $state<Kind>("tab");
  let pickedId = $state<string | null>(null);
  let shareAudio = $state(true);

  const visible = $derived(items.filter((i) => i.kind === activeKind));
  const selectedId = $derived(visible.some((i) => i.id === pickedId) ? pickedId : (visible[0]?.id ?? null));

  function cancel(): void {
    onAction({ type: "display-media", requestId, pick: null });
  }

  function confirmShare(): void {
    if (!selectedId) return;
    onAction({
      type: "display-media",
      requestId,
      pick: { kind: activeKind, id: selectedId, audio: activeKind === "tab" && shareAudio },
    });
  }
</script>

<div class="border-b border-pod-border px-4 py-3">
  <h2 class="text-sm font-medium text-foreground">
    <Copy id="browser.share.title" />
  </h2>
</div>

<div class="flex gap-1 border-b border-border px-4 py-2" role="tablist">
  {#each KINDS as kind (kind)}
    <Button
      variant={activeKind === kind ? "secondary" : "ghost"}
      size="default"
      role="tab"
      aria-selected={activeKind === kind}
      class={cn(activeKind !== kind && "text-muted-foreground")}
      onclick={() => (activeKind = kind)}
    >
      <Icon name={kind === "tab" ? "globe" : kind === "window" ? "app-window" : "monitor"} />
      <Copy id="browser.share.kind" variant={kind} />
    </Button>
  {/each}
</div>

<div class="grid max-h-80 min-h-48 grid-cols-3 gap-2.5 overflow-y-auto p-4">
  {#if visible.length === 0}
    <p class="col-span-3 py-10 text-center text-xs text-muted-foreground">
      {#if activeKind === "tab"}
        <Copy id="browser.share.empty_tabs" />
      {:else if desktopError}
        {desktopError}
      {:else}
        <Copy id="browser.share.empty_desktop" />
      {/if}
    </p>
  {:else}
    {#each visible as item (item.id)}
      <button
        type="button"
        class={cn(
          "flex flex-col gap-1.5 overflow-hidden rounded-panel border p-1.5 text-left transition-colors outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30",
          selectedId === item.id ? "border-ring bg-secondary/70" : "border-border bg-background hover:bg-muted/50",
        )}
        onclick={() => (pickedId = item.id)}
        ondblclick={confirmShare}
      >
        <div class="flex h-24 w-full items-center justify-center overflow-hidden rounded-control bg-muted">
          {#if item.thumb}
            <img src={item.thumb} alt="" class="size-full object-contain" />
          {/if}
        </div>
        <div class="px-1 pb-0.5">
          <div class="truncate text-xs font-medium text-foreground">
            {#if item.name}
              {item.name}
            {:else}
              <Copy id="browser.share.untitled" />
            {/if}
          </div>
          <div class="truncate text-2xs text-muted-foreground">{item.subtitle}</div>
        </div>
      </button>
    {/each}
  {/if}
</div>

<div class="flex items-center justify-between border-t border-border px-4 py-2.5">
  <div>
    {#if activeKind === "tab"}
      <label class="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
        <input type="checkbox" bind:checked={shareAudio} class="accent-primary" />
        <Copy id="browser.share.audio" />
      </label>
    {/if}
  </div>
  <div class="flex items-center gap-2">
    <Button variant="outline" size="default" onclick={cancel}>
      <Copy id="browser.share.cancel" />
    </Button>
    <Button variant="default" size="default" disabled={!selectedId} onclick={confirmShare}>
      <Copy id="browser.share.confirm" />
    </Button>
  </div>
</div>
