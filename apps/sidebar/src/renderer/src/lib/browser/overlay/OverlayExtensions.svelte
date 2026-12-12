<script lang="ts">
  // Chrome-style Extensions overflow popover: launch any pinned or unpinned extension in 1 click,
  // pin/unpin to control what appears in the toolbar, and reorder pinned extensions via drag or buttons.
  import { Copy } from "@context/dev-review";
  import { Button, Icon, Separator, cn } from "@context/ui";
  import type { OverlayRect } from "$shared/browser-overlay";
  import { onMount } from "svelte";
  import { copyPlain } from "../../copy";
  import type { BrowserStore } from "../browser.svelte";
  import { extensionToolbar, type ResolvedExtensionAction } from "../extension-toolbar.svelte";

  const {
    store,
    anchor,
    onDismiss,
    onManageExtensions,
  }: {
    store: BrowserStore;
    anchor: OverlayRect;
    onDismiss: () => void;
    onManageExtensions?: (() => void) | undefined;
  } = $props();

  let draggingId = $state<string | null>(null);
  let dropTarget = $state<{ readonly id: string; readonly position: "before" | "after" } | null>(null);
  let failedIcons = $state<Readonly<Record<string, boolean>>>({});

  onMount(() => extensionToolbar.retain());

  const activeTabId = $derived(store.activeTab?.webContentsId ?? null);
  const resolved = $derived(extensionToolbar.resolve(store.snapshot.extensions, activeTabId));
  const totalCount = $derived(resolved.pinned.length + resolved.unpinned.length);

  function activateFromMenu(item: ResolvedExtensionAction, eventType: "click" | "contextmenu"): void {
    onDismiss();
    // Anchor the extension popup to the puzzle button (just like Chrome) once the overlay lowers.
    queueMicrotask(() => {
      extensionToolbar.activate(item.id, activeTabId, anchor, eventType);
    });
  }

  function handleDragStart(e: DragEvent, id: string): void {
    draggingId = id;
    e.dataTransfer?.setData("text/plain", id);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
  }

  function handleDragOver(e: DragEvent, targetId: string): void {
    if (!draggingId || draggingId === targetId) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    const rect = el.getBoundingClientRect();
    const position: "before" | "after" = e.clientY < rect.top + rect.height / 2 ? "before" : "after";
    dropTarget = { id: targetId, position };
  }

  function handleDrop(e: DragEvent, targetId: string): void {
    e.preventDefault();
    if (draggingId && draggingId !== targetId && dropTarget?.id === targetId) {
      extensionToolbar.reorderPinned(draggingId, targetId, dropTarget.position, resolved.allIds);
    }
    draggingId = null;
    dropTarget = null;
  }

  function handleDragEnd(): void {
    draggingId = null;
    dropTarget = null;
  }

  function markIconFailed(id: string): void {
    failedIcons = { ...failedIcons, [id]: true };
  }
</script>

{#snippet extensionRow(item: ResolvedExtensionAction, index: number, pinnedListLength: number)}
  {@const isDropBefore = item.pinned && dropTarget?.id === item.id && dropTarget.position === "before"}
  {@const isDropAfter = item.pinned && dropTarget?.id === item.id && dropTarget.position === "after"}
  <div
    role="listitem"
    draggable={item.pinned}
    ondragstart={(e) => item.pinned && handleDragStart(e, item.id)}
    ondragover={(e) => item.pinned && handleDragOver(e, item.id)}
    ondrop={(e) => item.pinned && handleDrop(e, item.id)}
    ondragend={handleDragEnd}
    class={cn(
      "group/ext relative flex items-center gap-1.5 rounded-control px-1.5 py-1 transition-colors hover:bg-muted/70",
      draggingId === item.id && "opacity-45",
    )}
  >
    {#if isDropBefore}
      <span class="pointer-events-none absolute inset-x-1 top-0 h-0.5 rounded-full bg-ring"></span>
    {:else if isDropAfter}
      <span class="pointer-events-none absolute inset-x-1 bottom-0 h-0.5 rounded-full bg-ring"></span>
    {/if}
    <button
      type="button"
      tabindex={-1}
      class="flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left outline-none"
      onclick={() => activateFromMenu(item, "click")}
      oncontextmenu={(e: MouseEvent) => {
        e.preventDefault();
        activateFromMenu(item, "contextmenu");
      }}
    >
      <span class="relative flex size-5 shrink-0 items-center justify-center">
        {#if !failedIcons[item.id]}
          <img
            src={item.iconUrl}
            alt=""
            class="size-4 rounded-xs object-contain"
            onerror={() => markIconFailed(item.id)}
          />
        {:else}
          <span
            class="flex size-4 items-center justify-center rounded-xs bg-muted text-3xs font-semibold text-muted-foreground uppercase"
          >
            {item.name.slice(0, 1)}
          </span>
        {/if}
        {#if item.badgeText}
          <span
            class="pointer-events-none absolute -right-0.5 -bottom-0.5 max-w-5 truncate rounded-xs px-0.5 text-3xs/none font-medium text-white"
            style:background-color={item.badgeColor}
          >
            {item.badgeText}
          </span>
        {/if}
      </span>
      <span class="min-w-0 flex-1 truncate text-xs text-foreground">{item.name}</span>
    </button>

    <div class="flex shrink-0 items-center gap-0.5">
      {#if item.pinned && pinnedListLength > 1}
        <Button
          variant="ghost"
          size="icon-sm"
          tabindex={-1}
          disabled={index === 0}
          aria-label={copyPlain("browser.extensions.menu_move_up")}
          class="size-6 text-muted-foreground opacity-0 transition-opacity group-hover/ext:opacity-100 disabled:opacity-20"
          onclick={() => extensionToolbar.stepPinned(item.id, -1, resolved.allIds)}
        >
          <Icon name="chevron-up" class="size-3" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          tabindex={-1}
          disabled={index === pinnedListLength - 1}
          aria-label={copyPlain("browser.extensions.menu_move_down")}
          class="size-6 text-muted-foreground opacity-0 transition-opacity group-hover/ext:opacity-100 disabled:opacity-20"
          onclick={() => extensionToolbar.stepPinned(item.id, 1, resolved.allIds)}
        >
          <Icon name="chevron-down" class="size-3" />
        </Button>
      {/if}
      <Button
        variant={item.pinned ? "secondary" : "ghost"}
        size="icon-sm"
        tabindex={-1}
        aria-pressed={item.pinned}
        aria-label={copyPlain(item.pinned ? "browser.extensions.menu_unpin" : "browser.extensions.menu_pin")}
        class={cn("size-6", item.pinned ? "text-foreground" : "text-muted-foreground")}
        onclick={() => extensionToolbar.togglePin(item.id, resolved.allIds)}
      >
        <Icon name="pin" class="size-3" />
      </Button>
    </div>
  </div>
{/snippet}

<div class="flex items-center justify-between gap-2 px-1">
  <span class="text-xs font-semibold text-foreground"><Copy id="browser.extensions.menu_title" /></span>
  {#if onManageExtensions}
    <Button
      variant="ghost"
      size="xs"
      tabindex={-1}
      class="text-2xs text-muted-foreground"
      onclick={() => {
        onDismiss();
        onManageExtensions();
      }}
    >
      <Copy id="browser.extensions.menu_manage" />
    </Button>
  {/if}
</div>

{#if totalCount === 0}
  <p class="px-1 py-4 text-center text-xs text-muted-foreground">
    <Copy id="browser.extensions.menu_empty" />
  </p>
{:else}
  <div class="scroll-quiet flex max-h-96 flex-col gap-1 overflow-y-auto pr-0.5" role="list">
    {#if resolved.pinned.length > 0}
      <span class="px-1.5 pt-0.5 text-3xs font-medium tracking-wider text-muted-foreground uppercase">
        <Copy id="browser.extensions.menu_pinned" />
      </span>
      {#each resolved.pinned as item, idx (item.id)}
        {@render extensionRow(item, idx, resolved.pinned.length)}
      {/each}
    {/if}

    {#if resolved.pinned.length > 0 && resolved.unpinned.length > 0}
      <Separator class="my-1" />
    {/if}

    {#if resolved.unpinned.length > 0}
      <span class="px-1.5 pt-0.5 text-3xs font-medium tracking-wider text-muted-foreground uppercase">
        <Copy id="browser.extensions.menu_more" />
      </span>
      {#each resolved.unpinned as item, idx (item.id)}
        {@render extensionRow(item, idx, 0)}
      {/each}
    {/if}
  </div>
{/if}
