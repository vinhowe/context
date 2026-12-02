<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, cn } from "@context/ui";
  import AppWindow from "@lucide/svelte/icons/app-window";
  import Globe from "@lucide/svelte/icons/globe";
  import Monitor from "@lucide/svelte/icons/monitor";
  import type { BrowserOverlayAction, DisplayMediaItem } from "$shared/browser-overlay";
  import { copyPlain } from "../../copy";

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
  let selectedId = $state<string | null>(null);
  let shareAudio = $state(true);

  const visible = $derived(items.filter((i) => i.kind === activeKind));

  // invariant-ignore: no-unreasoned-effect -- keeps a valid item selected when switching source category tabs
  $effect(() => {
    const first = visible[0]?.id ?? null;
    if (!visible.some((i) => i.id === selectedId)) selectedId = first;
  });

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

<div
  class="fixed inset-0 z-50 grid place-items-center bg-background/55 p-4 outline-none"
  role="dialog"
  aria-modal="true"
  aria-label={copyPlain("browser.share.title")}
  tabindex={-1}
  data-modal-dialog="true"
  onpointerdown={(e) => {
    if (e.target === e.currentTarget) cancel();
  }}
>
  <div
    class="flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-popover border border-border bg-popover text-popover-foreground shadow-2xl"
  >
    <div class="border-b border-border px-4 py-3">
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
          {#if kind === "tab"}
            <Globe />
          {:else if kind === "window"}
            <AppWindow />
          {:else}
            <Monitor />
          {/if}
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
            onclick={() => (selectedId = item.id)}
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
  </div>
</div>
