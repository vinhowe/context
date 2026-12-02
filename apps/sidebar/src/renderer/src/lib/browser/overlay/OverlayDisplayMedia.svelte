<script lang="ts">
  import AppWindow from "@lucide/svelte/icons/app-window";
  import Globe from "@lucide/svelte/icons/globe";
  import Monitor from "@lucide/svelte/icons/monitor";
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
  let activeKind = $state<Kind>("tab");
  let selectedId = $state<string | null>(null);
  let shareAudio = $state(true);

  const visible = $derived(items.filter((i) => i.kind === activeKind));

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
  class="fixed inset-0 z-50 grid place-items-center bg-background/55 p-4"
  role="presentation"
  data-modal-dialog="true"
  onpointerdown={(e) => {
    if (e.target === e.currentTarget) cancel();
  }}
>
  <div
    class="flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-xl"
  >
    <div class="border-b border-border px-4 py-3">
      <h2 class="text-sm font-medium text-foreground">Choose what to share</h2>
    </div>

    <div class="flex gap-1 border-b border-border px-4 py-2">
      {#each [{ id: "tab" as const, label: "Browser Tab" }, { id: "window" as const, label: "Window" }, { id: "screen" as const, label: "Entire Screen" }] as tab (tab.id)}
        <button
          type="button"
          class="flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors {activeKind === tab.id
            ? 'bg-secondary font-medium text-secondary-foreground'
            : 'text-muted-foreground hover:bg-accent hover:text-foreground'}"
          onclick={() => (activeKind = tab.id)}
        >
          {#if tab.id === "tab"}
            <Globe class="size-3.5" />
          {:else if tab.id === "window"}
            <AppWindow class="size-3.5" />
          {:else}
            <Monitor class="size-3.5" />
          {/if}
          <span>{tab.label}</span>
        </button>
      {/each}
    </div>

    <div class="grid min-h-48 max-h-80 grid-cols-3 gap-2.5 overflow-y-auto p-4">
      {#if visible.length === 0}
        <p class="col-span-3 py-10 text-center text-xs text-muted-foreground">
          {activeKind === "tab"
            ? "No browser tabs available to share."
            : desktopError || "No sources found. Grant Screen Recording permission in macOS System Settings."}
        </p>
      {:else}
        {#each visible as item (item.id)}
          <button
            type="button"
            class="flex flex-col overflow-hidden rounded-md border text-left transition-colors {selectedId === item.id
              ? 'border-ring bg-accent'
              : 'border-border bg-background hover:bg-muted/50'}"
            onclick={() => (selectedId = item.id)}
            ondblclick={confirmShare}
          >
            <div class="flex h-24 w-full items-center justify-center bg-muted">
              {#if item.thumb}
                <img src={item.thumb} alt="" class="size-full object-contain" />
              {/if}
            </div>
            <div class="px-2 py-1.5">
              <div class="truncate text-xs font-medium text-foreground">{item.name || "Untitled"}</div>
              <div class="truncate text-2xs text-muted-foreground">{item.subtitle}</div>
            </div>
          </button>
        {/each}
      {/if}
    </div>

    <div class="flex items-center justify-between border-t border-border px-4 py-2.5">
      <div>
        {#if activeKind === "tab"}
          <label class="flex items-center gap-2 text-xs text-muted-foreground">
            <input type="checkbox" bind:checked={shareAudio} class="rounded border-border" />
            <span>Also share tab audio</span>
          </label>
        {/if}
      </div>
      <div class="flex items-center gap-2">
        <button
          type="button"
          class="h-7 rounded-md border border-border px-3 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          onclick={cancel}
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={!selectedId}
          class="h-7 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40"
          onclick={confirmShare}
        >
          Share
        </button>
      </div>
    </div>
  </div>
</div>
