<script lang="ts">
  import { Copy } from "@context/dev-review";
  import type { AgentThreadSummary } from "@context/agents";
  import { Button, Icon, Kbd, cn } from "@context/ui";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import { copyPlain, draftPlaceholder } from "../copy";
  import {
    agentLinkKey,
    type CanvasBoardOption,
    type OutlinerThreadOption,
    type PaneSurface,
    type TimelineTask,
  } from "./types";

  type SurfaceIcon = "globe" | "bot" | "pen" | "list-tree";

  interface PickerChoice {
    readonly key: string;
    readonly icon: SurfaceIcon;
    readonly title: string;
    readonly subtitle: string;
    readonly inWorkspace: boolean;
    readonly surface: PaneSurface;
  }

  const {
    activeTask,
    liveTabs,
    agentThreads,
    canvasBoards,
    outlinerThreads,
    canClose,
    onPickSurface,
    onNewBrowserTab,
    onCreateOutliner,
    onCreateCanvas,
    onCancel,
  }: {
    activeTask: TimelineTask | null;
    liveTabs: readonly BrowserTabSummary[];
    agentThreads: readonly AgentThreadSummary[];
    canvasBoards: readonly CanvasBoardOption[];
    outlinerThreads: readonly OutlinerThreadOption[];
    canClose: boolean;
    onPickSurface: (surface: PaneSurface, title: string, split?: boolean) => void;
    onNewBrowserTab: () => void;
    onCreateOutliner: (name: string) => Promise<void>;
    onCreateCanvas: (title: string) => Promise<void>;
    onCancel: () => void;
  } = $props();

  let query = $state("");
  let selectedIndex = $state(0);
  let inputEl = $state<HTMLInputElement | null>(null);

  // invariant-ignore: no-unreasoned-effect -- auto-focuses inline surface picker input on mount
  $effect(() => {
    const raf = requestAnimationFrame(() => inputEl?.focus());
    return () => cancelAnimationFrame(raf);
  });

  function collectChoices(): PickerChoice[] {
    const linkedTabs = new Set(activeTask?.tabUids ?? []);
    const linkedAgents = new Set(
      (activeTask?.agentThreads ?? []).map((a) => agentLinkKey(a.environmentId, a.threadId)),
    );
    const linkedBoards = new Set((activeTask?.canvasBoards ?? []).map((c) => c.boardId));
    const linkedOutliner = new Set((activeTask?.outlinerThreads ?? []).map((o) => o.threadId));
    const tabChoices: PickerChoice[] = liveTabs.map((tab) => ({
      key: `tab:${tab.uid}`,
      icon: "globe",
      title: tab.title || tab.url,
      subtitle: tab.url,
      inWorkspace: linkedTabs.has(tab.uid),
      surface: { kind: "browser", tabUid: tab.uid },
    }));
    const agentChoices: PickerChoice[] = agentThreads
      .filter((a) => !a.archived)
      .map((agent) => ({
        key: `agent:${agentLinkKey(agent.environmentId, agent.threadId)}`,
        icon: "bot",
        title: agent.title,
        subtitle: `${agent.projectName}, ${agent.machineLabel}`,
        inWorkspace: linkedAgents.has(agentLinkKey(agent.environmentId, agent.threadId)),
        surface: { kind: "agent", environmentId: agent.environmentId, threadId: agent.threadId },
      }));
    const boardChoices: PickerChoice[] = canvasBoards.map((board) => ({
      key: `canvas:${board.id}`,
      icon: "pen",
      title: board.title,
      subtitle: "Canvas board",
      inWorkspace: linkedBoards.has(board.id),
      surface: { kind: "canvas", boardId: board.id },
    }));
    const outlinerChoices: PickerChoice[] = outlinerThreads.map((thread) => ({
      key: `outliner:${thread.id}`,
      icon: "list-tree",
      title: thread.title,
      subtitle: "Outliner thread",
      inWorkspace: linkedOutliner.has(thread.id),
      surface: { kind: "outliner", threadId: thread.id },
    }));
    return [...tabChoices, ...agentChoices, ...boardChoices, ...outlinerChoices].toSorted(
      (a, b) => Number(b.inWorkspace) - Number(a.inWorkspace),
    );
  }

  const choices = $derived.by<readonly PickerChoice[]>(collectChoices);

  const filtered = $derived.by(() => {
    const q = query.trim().toLowerCase();
    if (!q) return choices.slice(0, 40);
    return choices
      .filter((c) => c.title.toLowerCase().includes(q) || c.subtitle.toLowerCase().includes(q))
      .slice(0, 40);
  });

  const clampedIndex = $derived(filtered.length === 0 ? 0 : Math.min(selectedIndex, filtered.length - 1));

  function stepSelection(delta: -1 | 1): void {
    if (filtered.length > 0) selectedIndex = (clampedIndex + delta + filtered.length) % filtered.length;
  }

  function handleKeydown(event: KeyboardEvent): void {
    const lower = event.key.toLowerCase();
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
    }
    if (event.key === "ArrowDown" || (event.ctrlKey && lower === "j")) {
      event.preventDefault();
      stepSelection(1);
    } else if (event.key === "ArrowUp" || (event.ctrlKey && lower === "k")) {
      event.preventDefault();
      stepSelection(-1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const chosen = filtered[clampedIndex];
      if (chosen) onPickSurface(chosen.surface, chosen.title, event.shiftKey);
    }
  }
  function createTitle(fallback: string): string {
    const trimmed = query.trim();
    return trimmed.length > 0 ? trimmed : (activeTask?.name ?? fallback);
  }
</script>

<div class="flex min-h-0 flex-1 flex-col items-center justify-start overflow-hidden bg-background p-4 pt-8">
  <div class="flex min-h-0 w-full max-w-md flex-col gap-2.5">
    <div class="flex items-center justify-between gap-2">
      <span class="text-xs font-medium text-foreground">
        <Copy id="browser.multiplex.pick_surface_title" />
      </span>
      {#if canClose}
        <Button
          variant="ghost"
          size="icon-xs"
          onclick={onCancel}
          aria-label={copyPlain("browser.multiplex.close_pane")}
        >
          <Icon name="x" class="size-3.5" />
        </Button>
      {/if}
    </div>

    <div class="flex flex-wrap items-center gap-1.5">
      <Button variant="outline" size="sm" class="h-6 px-2 text-2xs" onclick={onNewBrowserTab}>
        <Icon name="globe" class="size-3" />
        <span><Copy id="browser.multiplex.new_tab" /></span>
      </Button>
      <Button
        variant="outline"
        size="sm"
        class="h-6 px-2 text-2xs"
        onclick={() => void onCreateOutliner(createTitle("Workspace notes"))}
      >
        <Icon name="list-tree" class="size-3" />
        <span><Copy id="browser.multiplex.new_outliner" /></span>
      </Button>
      <Button
        variant="outline"
        size="sm"
        class="h-6 px-2 text-2xs"
        onclick={() => void onCreateCanvas(createTitle("Workspace board"))}
      >
        <Icon name="pen" class="size-3" />
        <span><Copy id="browser.multiplex.new_canvas" /></span>
      </Button>
    </div>

    <div class="flex items-center gap-1.5 rounded-control border border-border bg-surface px-2.5">
      <Icon name="search" class="size-3.5 shrink-0 text-muted-foreground" />
      <input
        bind:this={inputEl}
        bind:value={query}
        type="text"
        placeholder={copyPlain("browser.multiplex.pick_surface_placeholder")}
        class={cn(
          "h-8 min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground",
          draftPlaceholder("browser.multiplex.pick_surface_placeholder"),
        )}
        oninput={() => (selectedIndex = 0)}
        onkeydown={handleKeydown}
      />
      <Kbd>Esc</Kbd>
    </div>

    <div class="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto rounded-control border border-border/70 p-1">
      {#if filtered.length === 0}
        <p class="px-3 py-6 text-center text-xs text-muted-foreground">
          <Copy id="browser.multiplex.no_matching_surfaces" />
        </p>
      {:else}
        {#each filtered as choice, idx (choice.key)}
          <button
            type="button"
            tabindex={-1}
            class={cn(
              "flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left text-xs transition-colors",
              idx === clampedIndex ? "bg-accent text-accent-foreground" : "hover:bg-accent/50",
            )}
            onpointermove={() => (selectedIndex = idx)}
            onclick={(e: MouseEvent) => onPickSurface(choice.surface, choice.title, e.shiftKey)}
          >
            <Icon name={choice.icon} class="size-3.5 shrink-0 text-muted-foreground" />
            <span class="flex min-w-0 flex-1 flex-col">
              <span class="truncate font-medium">{choice.title}</span>
              <span class="truncate text-2xs text-muted-foreground">{choice.subtitle}</span>
            </span>
            {#if choice.inWorkspace}
              <span class="shrink-0 rounded-control bg-secondary px-1.5 py-0.5 text-3xs text-secondary-foreground">
                <Copy id="browser.multiplex.in_workspace" />
              </span>
            {/if}
          </button>
        {/each}
      {/if}
    </div>
    <div class="flex items-center gap-3 px-1 text-3xs text-muted-foreground">
      <span class="flex items-center gap-1">
        <Kbd>Enter</Kbd>
        <Copy id="browser.multiplex.open_action" />
      </span>
      <span class="flex items-center gap-1">
        <Kbd>Shift+Enter</Kbd>
        <Copy id="browser.multiplex.split_action" />
      </span>
    </div>
  </div>
</div>
