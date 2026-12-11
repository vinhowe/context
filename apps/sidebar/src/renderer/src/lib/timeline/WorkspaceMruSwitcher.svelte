<script lang="ts">
  import { PaletteDialog } from "@context/agents";
  import { Copy } from "@context/dev-review";
  import { Icon, Kbd, cn } from "@context/ui";
  import { copyPlain } from "../copy";
  import { taskDotClass, type TimelineTask } from "./types";
  import type { WorkspaceItem } from "./workspace";

  const {
    task,
    items,
    selectedIndex,
    currentKey,
    onHover,
    onCommit,
    onCancel,
  }: {
    task: TimelineTask | null;
    items: readonly WorkspaceItem[];
    selectedIndex: number;
    currentKey: string | null;
    onHover: (index: number) => void;
    onCommit: (item: WorkspaceItem, split?: boolean) => void;
    onCancel: () => void;
  } = $props();
</script>

<PaletteDialog
  {selectedIndex}
  backdropClass="items-center bg-background/40"
  surfaceClass="max-h-[60vh] w-[min(34rem,90vw)]"
  headerClass="h-9 justify-between gap-2"
  role="dialog"
  aria-modal="true"
  aria-label={copyPlain("browser.timeline.mru_workspace_title")}
  tabindex={-1}
  data-modal-dialog="true"
  data-workspace-mru-switcher
  onClose={onCancel}
>
  {#snippet header()}
    <span class="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
      {#if task}
        <span class={cn("size-2 shrink-0 rounded-full", taskDotClass(task.color))}></span>
        <span class="truncate">{task.name}</span>
      {:else}
        <span class="size-2 shrink-0 rounded-full bg-muted-foreground/40"></span>
        <span class="truncate"><Copy id="browser.timeline.unassigned" /></span>
      {/if}
    </span>
    <span class="shrink-0 text-2xs text-muted-foreground">
      <Copy id="browser.timeline.mru_workspace_release" />
    </span>
  {/snippet}

  {#if items.length === 0}
    <div class="px-3 py-5 text-center text-xs text-muted-foreground">
      <Copy id="browser.timeline.mru_workspace_empty" />
    </div>
  {:else}
    {#each items as item, idx (item.key)}
      {@const isCurrent = item.key === currentKey}
      {@const isClosed = item.kind === "closed-tab"}
      <button
        type="button"
        role="option"
        aria-selected={idx === selectedIndex}
        tabindex={-1}
        data-index={idx}
        class="flex w-full items-center gap-2.5 rounded-control px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-pod-hover aria-selected:bg-pod-hover aria-selected:text-foreground"
        onpointermove={() => onHover(idx)}
        onclick={(e: MouseEvent) => onCommit(item, e.shiftKey)}
      >
        <span class="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
          {#if item.kind === "tab" || item.kind === "closed-tab"}
            {#if item.favicon}
              <img
                src={item.favicon}
                alt=""
                class={cn("size-3.5 rounded-xs object-contain", isClosed && "opacity-55")}
              />
            {:else}
              <Icon name="globe" class={cn("size-3.5", isClosed && "opacity-55")} />
            {/if}
          {:else if item.kind === "agent"}
            <Icon name="bot" class="size-3.5" />
          {:else if item.kind === "canvas"}
            <Icon name="pen" class="size-3.5" />
          {:else if item.kind === "terminal"}
            <Icon name="terminal" class="size-3.5" />
          {:else}
            <Icon name="list-tree" class="size-3.5" />
          {/if}
        </span>
        <span class="flex min-w-0 flex-1 flex-col">
          <span class={cn("truncate font-medium", isClosed ? "text-muted-foreground" : "text-foreground")}>
            {item.title}
          </span>
          <span class="truncate text-2xs text-muted-foreground">{item.subtitle}</span>
        </span>
        {#if isCurrent}
          <span class="shrink-0 text-3xs font-medium text-primary">
            <Copy id="browser.timeline.current_badge" />
          </span>
        {:else if isClosed}
          <span class="shrink-0 text-3xs text-muted-foreground">
            <Copy id="browser.timeline.closed_badge" />
          </span>
        {/if}
      </button>
    {/each}
  {/if}

  {#snippet footer()}
    <span class="flex items-center gap-1">
      <Kbd>Option+Tab</Kbd>
      <Copy id="browser.timeline.mru_cycle" />
    </span>
    <span class="flex items-center gap-1">
      <Kbd>Shift+Enter</Kbd>
      <Copy id="browser.multiplex.split_action" />
    </span>
    <span class="ml-auto flex items-center gap-1">
      <Kbd>Esc</Kbd>
      <Copy id="browser.timeline.mru_cancel" />
    </span>
  {/snippet}
</PaletteDialog>
