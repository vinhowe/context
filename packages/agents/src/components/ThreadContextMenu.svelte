<script lang="ts">
  import Archive from "@lucide/svelte/icons/archive";
  import ArchiveRestore from "@lucide/svelte/icons/archive-restore";
  import GitBranch from "@lucide/svelte/icons/git-branch";
  import Hash from "@lucide/svelte/icons/hash";
  import Pencil from "@lucide/svelte/icons/pencil";
  import Trash2 from "@lucide/svelte/icons/trash-2";

  import { copy, plain } from "../lib/copy";
  import type { SidebarThreadEntry } from "../lib/sidebarSections";
  import {
    buildThreadMenuItems,
    clampMenuPosition,
    menuKeyIntent,
    stepMenuIndex,
    type ThreadMenuActionId,
    type ThreadMenuItem,
  } from "../lib/threadContextMenu";
  import { cn } from "@context/ui";
  import Text from "./Text.svelte";

  const {
    entry,
    x,
    y,
    onSelect,
    onClose,
  }: {
    entry: SidebarThreadEntry;
    x: number;
    y: number;
    onSelect: (action: ThreadMenuActionId) => void;
    onClose: () => void;
  } = $props();

  const items = $derived(buildThreadMenuItems(entry));
  let highlighted = $state(0);
  let confirmingId = $state<ThreadMenuActionId | null>(null);
  let menuEl: HTMLDivElement | undefined = $state();
  let menuSize = $state({ width: 184, height: 180 });

  const pos = $derived(
    clampMenuPosition({ x, y }, menuSize, {
      width: typeof window === "undefined" ? 1280 : window.innerWidth,
      height: typeof window === "undefined" ? 800 : window.innerHeight,
    }),
  );

  $effect(() => {
    if (!menuEl) return;
    const rect = menuEl.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      menuSize = { width: Math.ceil(rect.width), height: Math.ceil(rect.height) };
    }
  });

  function setHighlight(index: number): void {
    highlighted = index;
    confirmingId = null;
  }

  function triggerItem(item: ThreadMenuItem | undefined): void {
    if (!item) return;
    if (item.confirmLabel && confirmingId !== item.id) {
      confirmingId = item.id;
      return;
    }
    onSelect(item.id);
    onClose();
  }

  function onWindowKeyDown(event: KeyboardEvent): void {
    const intent = menuKeyIntent(event);
    if (intent === null) return;
    event.preventDefault();
    event.stopPropagation();
    if (intent === "close") onClose();
    else if (intent === "next") setHighlight(stepMenuIndex(highlighted, items.length, 1));
    else if (intent === "prev") setHighlight(stepMenuIndex(highlighted, items.length, -1));
    else if (intent === "first") setHighlight(0);
    else if (intent === "last") setHighlight(Math.max(0, items.length - 1));
    else if (!event.repeat) triggerItem(items[highlighted]);
  }

  $effect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (menuEl && event.target instanceof Node && menuEl.contains(event.target)) return;
      onClose();
    };
    const onScroll = (event: Event) => {
      if (menuEl && event.target instanceof Node && menuEl.contains(event.target)) return;
      onClose();
    };
    window.addEventListener("keydown", onWindowKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("blur", onClose);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("keydown", onWindowKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("resize", onClose);
    };
  });
</script>

<div
  bind:this={menuEl}
  class="fixed z-50 min-w-44 rounded-popover border bg-popover p-1 text-popover-foreground shadow-lg"
  style={`left: ${pos.x}px; top: ${pos.y}px;`}
  role="menu"
  tabindex="-1"
  aria-label={plain(copy("agents.sidebar.menu_label"))}
  data-modal-dialog="true"
  data-thread-context-menu
  onpointerdown={(event) => event.stopPropagation()}
  oncontextmenu={(event) => event.preventDefault()}
>
  {#each items as item, index (item.id)}
    {#if item.separatorBefore}
      <div class="my-1 h-px bg-border" role="separator"></div>
    {/if}
    {@const active = index === highlighted}
    {@const confirming = confirmingId === item.id}
    <button
      type="button"
      role="menuitem"
      tabindex="-1"
      data-menu-action={item.id}
      data-highlighted={active || undefined}
      data-confirming={confirming || undefined}
      class={cn(
        "flex h-7 w-full items-center gap-2 rounded-control px-2 text-left text-xs transition-colors",
        confirming
          ? "bg-destructive/15 font-medium text-destructive"
          : item.destructive
            ? cn("text-destructive", active && "bg-destructive/10")
            : cn("text-popover-foreground", active && "bg-accent text-accent-foreground"),
      )}
      onpointermove={() => {
        if (highlighted !== index) highlighted = index;
      }}
      onclick={() => triggerItem(item)}
    >
      {#if item.icon === "pencil"}
        <Pencil class="size-3.5 shrink-0" />
      {:else if item.icon === "archive"}
        <Archive class="size-3.5 shrink-0" />
      {:else if item.icon === "archive-restore"}
        <ArchiveRestore class="size-3.5 shrink-0" />
      {:else if item.icon === "git-branch"}
        <GitBranch class="size-3.5 shrink-0" />
      {:else if item.icon === "hash"}
        <Hash class="size-3.5 shrink-0" />
      {:else}
        <Trash2 class="size-3.5 shrink-0" />
      {/if}
      <span class="truncate">
        <Text text={confirming && item.confirmLabel ? item.confirmLabel : item.label} />
      </span>
    </button>
  {/each}
</div>
