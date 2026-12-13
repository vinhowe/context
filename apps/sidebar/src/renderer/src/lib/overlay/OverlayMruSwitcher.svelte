<script lang="ts">
  // Layer 2 (#overlay) presentation of Ctrl+Tab (tasks) and Option+Tab (workspace) MRU switchers.
  import { PaletteDialog } from "@context/agents";
  import { Copy } from "@context/dev-review";
  import { Icon, Kbd, cn } from "@context/ui";
  import type { ContextOverlayEvent, ContextOverlaySurface } from "$shared/context-overlay";
  import BrowserTabFavicon from "../browser/BrowserTabFavicon.svelte";
  import { copyPlain } from "../copy";
  import { taskDotClass, type TaskColorId } from "../timeline/types";

  type MruSurface = Extract<ContextOverlaySurface, { readonly kind: "mru-tasks" | "mru-workspace" }>;

  const {
    surface,
    onEvent,
  }: {
    surface: MruSurface;
    onEvent: (event: ContextOverlayEvent) => void;
  } = $props();

  function listMoveDelta(event: KeyboardEvent): -1 | 0 | 1 {
    const key = event.key.toLowerCase();
    if (event.key === "ArrowDown" || key === "j" || (event.ctrlKey && key === "n")) return 1;
    if (event.key === "ArrowUp" || key === "k" || (event.ctrlKey && key === "p")) return -1;
    return 0;
  }

  function onWindowKeyDown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (event.key === "Escape" || (event.ctrlKey && event.key.toLowerCase() === "c")) {
      event.preventDefault();
      event.stopImmediatePropagation();
      onEvent({ target: surface.kind, type: "cancel" });
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "t") {
      event.preventDefault();
      event.stopImmediatePropagation();
      onEvent({ target: surface.kind, type: "cancel" });
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (surface.kind === "mru-tasks") onEvent({ target: "mru-tasks", type: "commit" });
      else onEvent({ target: "mru-workspace", type: "commit", split: event.shiftKey });
      return;
    }
    const delta = listMoveDelta(event);
    if (delta !== 0) {
      event.preventDefault();
      event.stopImmediatePropagation();
      onEvent({ target: surface.kind, type: "step", delta });
    }
  }
</script>

<svelte:window onkeydown={onWindowKeyDown} />

{#if surface.kind === "mru-tasks"}
  <PaletteDialog
    selectedIndex={surface.selectedIndex}
    backdropClass="items-center bg-background/40"
    surfaceClass="max-h-[60vh] w-[min(34rem,90vw)]"
    headerClass="h-9 justify-between gap-2"
    role="dialog"
    aria-modal="true"
    aria-label={copyPlain("browser.timeline.mru_tasks_title")}
    tabindex={-1}
    data-modal-dialog="true"
    data-task-mru-switcher
    onClose={() => onEvent({ target: "mru-tasks", type: "cancel" })}
  >
    {#snippet header()}
      <span class="flex items-center gap-1.5 text-xs font-medium text-foreground">
        <Icon name="clock" class="size-3.5 text-muted-foreground" />
        <Copy id="browser.timeline.mru_tasks_title" />
      </span>
      <span class="text-2xs text-muted-foreground">
        <Copy id="browser.timeline.mru_tasks_release" />
      </span>
    {/snippet}

    {#each surface.tasks as task, idx (task.id)}
      <button
        type="button"
        role="option"
        aria-selected={idx === surface.selectedIndex}
        tabindex={-1}
        data-index={idx}
        class="flex w-full items-center gap-2.5 rounded-control px-2.5 py-2 text-left text-xs transition-colors hover:bg-pod-hover aria-selected:bg-pod-hover aria-selected:text-foreground"
        onpointermove={() => onEvent({ target: "mru-tasks", type: "hover", index: idx })}
        onclick={() => onEvent({ target: "mru-tasks", type: "commit", index: idx })}
      >
        <span
          class={cn(
            "size-2.5 shrink-0 rounded-full",
            task.isPrivate
              ? task.isCurrent
                ? "border-[1.5px] border-foreground bg-transparent"
                : "border-[1.5px] border-muted-foreground/70 bg-transparent"
              : taskDotClass(task.color as TaskColorId),
          )}
        ></span>
        <span class="flex min-w-0 flex-1 flex-col gap-0.5">
          <span class="flex items-center gap-1.5">
            <span class="truncate font-medium text-foreground">{task.displayName}</span>
            {#if task.isCurrent}
              <span class="shrink-0 text-3xs font-medium text-primary">
                <Copy id="browser.timeline.current_badge" />
              </span>
            {/if}
          </span>
          {#if !task.hiddenPrivate}
            <span class="flex items-center gap-2 truncate text-2xs text-muted-foreground">
              {#if task.tabCount > 0}
                <span class="inline-flex min-w-0 items-center gap-1 truncate">
                  <Icon name="globe" class="size-3 shrink-0" />
                  <span class="truncate">{task.tabPreviewText}</span>
                </span>
              {/if}
              {#if task.firstNoteTitle}
                <span class="inline-flex shrink-0 items-center gap-1">
                  <Icon name="list-tree" class="size-3" />
                  <span class="max-w-28 truncate">{task.firstNoteTitle}</span>
                </span>
              {/if}
              {#if task.agentCount > 0}
                <span class="inline-flex shrink-0 items-center gap-1 tabular-nums">
                  <Icon name="bot" class="size-3" />
                  <span>{task.agentCount}</span>
                </span>
              {/if}
              {#if task.canvasCount > 0}
                <span class="inline-flex shrink-0 items-center gap-1 tabular-nums">
                  <Icon name="pen" class="size-3" />
                  <span>{task.canvasCount}</span>
                </span>
              {/if}
              {#if task.terminalCount > 0}
                <span class="inline-flex shrink-0 items-center gap-1 tabular-nums">
                  <Icon name="terminal" class="size-3" />
                  <span>{task.terminalCount}</span>
                </span>
              {/if}
            </span>
          {/if}
        </span>
        <span class="flex shrink-0 items-center gap-1 text-2xs text-muted-foreground tabular-nums">
          {#if !task.hiddenPrivate && task.tabCount > 0}
            <span class="rounded-sm bg-muted px-1.5 py-0.5">{task.tabCount}</span>
          {/if}
        </span>
      </button>
    {/each}

    {#snippet footer()}
      <span class="flex items-center gap-1">
        <Kbd>Ctrl+Tab</Kbd><Kbd>Ctrl+J</Kbd><Kbd>Ctrl+K</Kbd>
        <Copy id="browser.timeline.mru_cycle" />
      </span>
      <span class="ml-auto flex items-center gap-1">
        <Kbd>Esc</Kbd>
        <Copy id="browser.timeline.mru_cancel" />
      </span>
    {/snippet}
  </PaletteDialog>
{:else}
  <PaletteDialog
    selectedIndex={surface.selectedIndex}
    backdropClass="items-center bg-background/40"
    surfaceClass="max-h-[60vh] w-[min(34rem,90vw)]"
    headerClass="h-9 justify-between gap-2"
    role="dialog"
    aria-modal="true"
    aria-label={copyPlain("browser.timeline.mru_workspace_title")}
    tabindex={-1}
    data-modal-dialog="true"
    data-workspace-mru-switcher
    onClose={() => onEvent({ target: "mru-workspace", type: "cancel" })}
  >
    {#snippet header()}
      <span class="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
        {#if surface.taskName && surface.taskColor}
          <span class={cn("size-2 shrink-0 rounded-full", taskDotClass(surface.taskColor as TaskColorId))}></span>
          <span class="truncate">{surface.taskName}</span>
        {:else}
          <span class="size-2 shrink-0 rounded-full bg-muted-foreground/40"></span>
          <span class="truncate"><Copy id="browser.timeline.unassigned" /></span>
        {/if}
      </span>
      <span class="shrink-0 text-2xs text-muted-foreground">
        <Copy id="browser.timeline.mru_workspace_release" />
      </span>
    {/snippet}

    {#if surface.items.length === 0}
      <div class="px-3 py-5 text-center text-xs text-muted-foreground">
        <Copy id="browser.timeline.mru_workspace_empty" />
      </div>
    {:else}
      {#each surface.items as item, idx (item.key)}
        <button
          type="button"
          role="option"
          aria-selected={idx === surface.selectedIndex}
          tabindex={-1}
          data-index={idx}
          class="flex w-full items-center gap-2.5 rounded-control px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-pod-hover aria-selected:bg-pod-hover aria-selected:text-foreground"
          onpointermove={() => onEvent({ target: "mru-workspace", type: "hover", index: idx })}
          onclick={(e: MouseEvent) =>
            onEvent({ target: "mru-workspace", type: "commit", index: idx, split: e.shiftKey })}
        >
          <span class="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
            {#if item.kind === "tab" || item.kind === "closed-tab"}
              {#if item.favicon}
                <BrowserTabFavicon src={item.favicon} class={cn(item.isClosed && "opacity-55")} />
              {:else}
                <Icon name="globe" class={cn("size-3.5", item.isClosed && "opacity-55")} />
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
            <span class={cn("truncate font-medium", item.isClosed ? "text-muted-foreground" : "text-foreground")}>
              {item.title}
            </span>
            <span class="truncate text-2xs text-muted-foreground">{item.subtitle}</span>
          </span>
          {#if item.isCurrent}
            <span class="shrink-0 text-3xs font-medium text-primary">
              <Copy id="browser.timeline.current_badge" />
            </span>
          {:else if item.isClosed}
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
{/if}
