<script lang="ts">
  import { Copy } from "@context/dev-review";
  import type { AgentTerminalSummary, AgentThreadSummary } from "@context/agents";
  import { Button, FloatingSurface, Icon, cn } from "@context/ui";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import { copyPlain, draftPlaceholder } from "../copy";
  import { getWorkspaceTerminalLaunchPlan, type TerminalLaunchTarget } from "./terminal-actions";
  import {
    agentLinkKey,
    terminalLinkKey,
    type CanvasBoardOption,
    type OutlinerThreadOption,
    type TimelineTask,
  } from "./types";

  type PickerTab = "tabs" | "outliner" | "agents" | "canvas" | "terminals";

  const {
    task,
    liveTabs,
    outlinerThreads,
    agentThreads,
    canvasBoards,
    terminals = [],
    initialTab = "outliner",
    onToggleTab,
    onToggleOutliner,
    onToggleAgent,
    onToggleCanvas,
    onToggleTerminal,
    onCreateOutlinerThread,
    onCreateCanvasBoard,
    onCreateTerminal,
    onOpenNewTab,
    onClose,
  }: {
    task: TimelineTask;
    liveTabs: readonly BrowserTabSummary[];
    outlinerThreads: readonly OutlinerThreadOption[];
    agentThreads: readonly AgentThreadSummary[];
    canvasBoards: readonly CanvasBoardOption[];
    terminals?: readonly AgentTerminalSummary[];
    initialTab?: PickerTab;
    onToggleTab: (uid: string) => void;
    onToggleOutliner: (thread: OutlinerThreadOption) => void;
    onToggleAgent: (agent: AgentThreadSummary) => void;
    onToggleCanvas: (board: CanvasBoardOption) => void;
    onToggleTerminal?: (terminal: AgentTerminalSummary) => void;
    onCreateOutlinerThread: (name: string) => Promise<void>;
    onCreateCanvasBoard: (title: string) => Promise<void>;
    onCreateTerminal?: (target?: TerminalLaunchTarget) => Promise<void>;
    onOpenNewTab: () => void;
    onClose: () => void;
  } = $props();

  let activeTab = $state<PickerTab>("outliner");
  let query = $state("");
  let creating = $state(false);
  let showTerminalTargets = $state(false);
  let inputEl = $state<HTMLInputElement | null>(null);

  const terminalPlan = $derived(
    getWorkspaceTerminalLaunchPlan({
      task,
      agentThreads,
      terminals,
    }),
  );

  // invariant-ignore: no-unreasoned-effect -- initializes tab and focuses search input when picker mounts
  $effect(() => {
    activeTab = initialTab;
    const raf = requestAnimationFrame(() => inputEl?.focus());
    return () => cancelAnimationFrame(raf);
  });

  const normalized = $derived(query.trim().toLowerCase());
  const linkedTabUids = $derived(new Set(task.tabUids));
  const linkedOutlinerIds = $derived(new Set(task.outlinerThreads.map((o) => o.threadId)));
  const linkedAgentKeys = $derived(new Set(task.agentThreads.map((a) => agentLinkKey(a.environmentId, a.threadId))));
  const linkedCanvasIds = $derived(new Set(task.canvasBoards.map((c) => c.boardId)));
  const linkedTerminalKeys = $derived(
    new Set((task.terminals ?? []).map((t) => terminalLinkKey(t.environmentId, t.threadId, t.terminalId))),
  );

  const filteredTabs = $derived(
    liveTabs.filter(
      (t) => !normalized || t.title.toLowerCase().includes(normalized) || t.url.toLowerCase().includes(normalized),
    ),
  );
  const filteredOutliner = $derived(
    outlinerThreads.filter((t) => !normalized || t.title.toLowerCase().includes(normalized)),
  );
  const filteredAgents = $derived(
    agentThreads.filter(
      (a) =>
        !normalized || a.title.toLowerCase().includes(normalized) || a.projectName.toLowerCase().includes(normalized),
    ),
  );
  const filteredCanvas = $derived(
    canvasBoards.filter((b) => !normalized || b.title.toLowerCase().includes(normalized)),
  );
  const filteredTerminals = $derived(
    terminals.filter(
      (t) =>
        !normalized ||
        t.title.toLowerCase().includes(normalized) ||
        t.cwd.toLowerCase().includes(normalized) ||
        t.machineLabel.toLowerCase().includes(normalized),
    ),
  );
  const canCreateOutliner = $derived(
    activeTab === "outliner" &&
      query.trim().length > 0 &&
      !outlinerThreads.some((t) => t.title.trim().toLowerCase() === normalized),
  );
  const canCreateCanvas = $derived(
    activeTab === "canvas" &&
      query.trim().length > 0 &&
      !canvasBoards.some((b) => b.title.trim().toLowerCase() === normalized),
  );

  async function runCreate(fn: (value: string) => Promise<void>): Promise<void> {
    const trimmed = query.trim();
    if (!trimmed || creating) return;
    creating = true;
    try {
      await fn(trimmed);
      query = "";
    } finally {
      creating = false;
    }
  }
</script>

<div
  class="fixed inset-0 z-50 flex items-start justify-center bg-background/55 pt-16 backdrop-blur-[1px]"
  data-key-scope="overlay"
  data-modal-dialog=""
  role="presentation"
  onpointerdown={(e) => {
    if (e.target === e.currentTarget) onClose();
  }}
  onkeydown={(e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
    }
  }}
>
  <FloatingSurface kind="dialog" class="flex w-[min(28rem,92vw)] flex-col gap-2">
    <div class="flex items-center justify-between gap-2">
      <div class="flex min-w-0 items-center gap-1.5 text-xs font-medium">
        <Icon name="link" class="size-3.5 shrink-0 text-muted-foreground" />
        <span class="truncate">{task.name}</span>
      </div>
      <Button variant="ghost" size="icon-xs" aria-label={copyPlain("browser.timeline.close")} onclick={onClose}>
        <Icon name="x" class="size-3.5" />
      </Button>
    </div>

    <div class="flex items-center gap-1 rounded-control bg-muted/50 p-0.5">
      <Button
        variant={activeTab === "outliner" ? "secondary" : "ghost"}
        size="sm"
        class="h-6 flex-1 justify-center px-1 text-xs"
        onclick={() => (activeTab = "outliner")}
      >
        <Icon name="list-tree" class="size-3" />
        <span><Copy id="browser.timeline.kind_outliner" /></span>
        <span class="text-2xs text-muted-foreground tabular-nums">{task.outlinerThreads.length}</span>
      </Button>
      <Button
        variant={activeTab === "agents" ? "secondary" : "ghost"}
        size="sm"
        class="h-6 flex-1 justify-center px-1 text-xs"
        onclick={() => (activeTab = "agents")}
      >
        <Icon name="bot" class="size-3" />
        <span><Copy id="browser.timeline.kind_agents" /></span>
        <span class="text-2xs text-muted-foreground tabular-nums">{task.agentThreads.length}</span>
      </Button>
      <Button
        variant={activeTab === "canvas" ? "secondary" : "ghost"}
        size="sm"
        class="h-6 flex-1 justify-center px-1 text-xs"
        onclick={() => (activeTab = "canvas")}
      >
        <Icon name="pen" class="size-3" />
        <span><Copy id="browser.timeline.kind_canvas" /></span>
        <span class="text-2xs text-muted-foreground tabular-nums">{task.canvasBoards.length}</span>
      </Button>
      <Button
        variant={activeTab === "tabs" ? "secondary" : "ghost"}
        size="sm"
        class="h-6 flex-1 justify-center px-1 text-xs"
        onclick={() => (activeTab = "tabs")}
      >
        <Icon name="globe" class="size-3" />
        <span><Copy id="browser.timeline.kind_tabs" /></span>
        <span class="text-2xs text-muted-foreground tabular-nums">{task.tabUids.length}</span>
      </Button>
      <Button
        variant={activeTab === "terminals" ? "secondary" : "ghost"}
        size="sm"
        class="h-6 flex-1 justify-center px-1 text-xs"
        onclick={() => (activeTab = "terminals")}
      >
        <Icon name="terminal" class="size-3" />
        <span><Copy id="browser.timeline.kind_terminals" /></span>
        <span class="text-2xs text-muted-foreground tabular-nums">{(task.terminals ?? []).length}</span>
      </Button>
    </div>

    <div class="flex items-center gap-1.5 rounded-control border border-border bg-background px-2">
      <Icon name="search" class="size-3.5 shrink-0 text-muted-foreground" />
      <input
        bind:this={inputEl}
        bind:value={query}
        type="text"
        placeholder={copyPlain("browser.timeline.picker_search")}
        class={cn(
          "h-7 min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground",
          draftPlaceholder("browser.timeline.picker_search"),
        )}
        onkeydown={(e) => {
          if (e.key === "Enter" && canCreateOutliner) {
            e.preventDefault();
            void runCreate(onCreateOutlinerThread);
          } else if (e.key === "Enter" && canCreateCanvas) {
            e.preventDefault();
            void runCreate(onCreateCanvasBoard);
          }
        }}
      />
    </div>

    <div class="flex max-h-64 flex-col gap-0.5 overflow-y-auto">
      {#if activeTab === "outliner"}
        {#if canCreateOutliner}
          <button
            type="button"
            disabled={creating}
            class="flex h-7 items-center gap-1.5 rounded-control px-2 text-left text-xs text-foreground transition-colors hover:bg-accent"
            onclick={() => void runCreate(onCreateOutlinerThread)}
          >
            <Icon name="plus" class="size-3.5 shrink-0 text-muted-foreground" />
            <span class="truncate"><Copy id="browser.timeline.create_outliner" params={{ name: query.trim() }} /></span>
          </button>
        {/if}
        {#each filteredOutliner as thread (thread.id)}
          {@const checked = linkedOutlinerIds.has(thread.id)}
          <button
            type="button"
            class={cn(
              "flex h-7 items-center gap-1.5 rounded-control px-2 text-left text-xs transition-colors hover:bg-accent",
              checked && "bg-secondary/70 font-medium",
            )}
            onclick={() => onToggleOutliner(thread)}
          >
            <Icon name="list-tree" class="size-3.5 shrink-0 text-muted-foreground" />
            <span class="min-w-0 flex-1 truncate">{thread.title}</span>
            {#if checked}<Icon name="check" class="size-3.5 shrink-0 text-foreground" />{/if}
          </button>
        {:else}
          {#if !canCreateOutliner}
            <p class="px-2 py-4 text-center text-xs text-muted-foreground">
              <Copy id="browser.timeline.picker_empty_outliner" />
            </p>
          {/if}
        {/each}
      {:else if activeTab === "agents"}
        {#each filteredAgents as agent (agent.key)}
          {@const checked = linkedAgentKeys.has(agent.key)}
          <button
            type="button"
            class={cn(
              "flex h-7 items-center gap-1.5 rounded-control px-2 text-left text-xs transition-colors hover:bg-accent",
              checked && "bg-secondary/70 font-medium",
            )}
            onclick={() => onToggleAgent(agent)}
          >
            <Icon name="bot" class="size-3.5 shrink-0 text-muted-foreground" />
            <span class="min-w-0 flex-1 truncate">{agent.title}</span>
            <span class="max-w-24 shrink-0 truncate text-2xs text-muted-foreground">{agent.projectName}</span>
            {#if checked}<Icon name="check" class="size-3.5 shrink-0 text-foreground" />{/if}
          </button>
        {:else}
          <p class="px-2 py-4 text-center text-xs text-muted-foreground">
            <Copy id="browser.timeline.picker_empty_agents" />
          </p>
        {/each}
      {:else if activeTab === "canvas"}
        {#if canCreateCanvas}
          <button
            type="button"
            disabled={creating}
            class="flex h-7 items-center gap-1.5 rounded-control px-2 text-left text-xs text-foreground transition-colors hover:bg-accent"
            onclick={() => void runCreate(onCreateCanvasBoard)}
          >
            <Icon name="plus" class="size-3.5 shrink-0 text-muted-foreground" />
            <span class="truncate"><Copy id="browser.timeline.create_canvas" params={{ name: query.trim() }} /></span>
          </button>
        {/if}
        {#each filteredCanvas as board (board.id)}
          {@const checked = linkedCanvasIds.has(board.id)}
          <button
            type="button"
            class={cn(
              "flex h-7 items-center gap-1.5 rounded-control px-2 text-left text-xs transition-colors hover:bg-accent",
              checked && "bg-secondary/70 font-medium",
            )}
            onclick={() => onToggleCanvas(board)}
          >
            <Icon name="pen" class="size-3.5 shrink-0 text-muted-foreground" />
            <span class="min-w-0 flex-1 truncate">{board.title}</span>
            {#if checked}<Icon name="check" class="size-3.5 shrink-0 text-foreground" />{/if}
          </button>
        {:else}
          {#if !canCreateCanvas}
            <p class="px-2 py-4 text-center text-xs text-muted-foreground">
              <Copy id="browser.timeline.picker_empty_canvas" />
            </p>
          {/if}
        {/each}
      {:else if activeTab === "terminals"}
        {#if onCreateTerminal}
          {@const defTarget = terminalPlan.defaultTarget}
          <div class="flex items-center gap-0.5">
            <button
              type="button"
              class="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-control px-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              onclick={() => {
                void onCreateTerminal(defTarget ?? undefined);
                onClose();
              }}
            >
              <Icon name="plus" class="size-3.5 shrink-0" />
              <span class="shrink-0"><Copy id="browser.timeline.open_terminal_in_task" /></span>
              {#if defTarget}
                <span class="min-w-0 flex-1 truncate text-right text-2xs text-muted-foreground">
                  {defTarget.shortLabel}
                </span>
              {/if}
            </button>
            {#if terminalPlan.targets.length > 1}
              <Button
                variant={showTerminalTargets ? "secondary" : "ghost"}
                size="icon-xs"
                class="h-7 w-7 shrink-0"
                aria-label={copyPlain("browser.multiplex.choose_terminal_target")}
                aria-expanded={showTerminalTargets}
                onclick={() => (showTerminalTargets = !showTerminalTargets)}
              >
                <Icon name={showTerminalTargets ? "chevron-up" : "chevron-down"} class="size-3" />
              </Button>
            {/if}
          </div>
          {#if showTerminalTargets && terminalPlan.targets.length > 1}
            <div class="mb-1 flex flex-col gap-0.5 rounded-control border border-border/70 bg-background/70 p-1">
              {#each terminalPlan.targets as target, idx (target.key)}
                <button
                  type="button"
                  class="flex h-6 items-center gap-1.5 rounded-control px-1.5 text-left text-xs transition-colors hover:bg-accent"
                  onclick={() => {
                    void onCreateTerminal(target);
                    onClose();
                  }}
                >
                  <Icon
                    name={target.kind === "agent" ? "bot" : "terminal"}
                    class="size-3 shrink-0 text-muted-foreground"
                  />
                  <span class="min-w-0 flex-1 truncate text-foreground">
                    {target.kind === "machine" ? target.machineLabel : target.sourceLabel}
                  </span>
                  <span class="max-w-28 shrink-0 truncate text-2xs text-muted-foreground">{target.shortLabel}</span>
                  {#if idx === 0}
                    <span class="shrink-0 rounded-control bg-secondary px-1 py-0.5 text-3xs text-secondary-foreground">
                      <Copy id="browser.multiplex.default_target" />
                    </span>
                  {/if}
                </button>
              {/each}
            </div>
          {/if}
        {/if}
        {#each filteredTerminals as term (term.key)}
          {@const checked = linkedTerminalKeys.has(term.key)}
          <button
            type="button"
            class={cn(
              "flex h-7 items-center gap-1.5 rounded-control px-2 text-left text-xs transition-colors hover:bg-accent",
              checked && "bg-secondary/70 font-medium",
            )}
            onclick={() => onToggleTerminal?.(term)}
          >
            <Icon name="terminal" class="size-3.5 shrink-0 text-muted-foreground" />
            <span class="min-w-0 flex-1 truncate">{term.title}</span>
            <span class="max-w-24 shrink-0 truncate text-2xs text-muted-foreground">{term.machineLabel}</span>
            {#if checked}<Icon name="check" class="size-3.5 shrink-0 text-foreground" />{/if}
          </button>
        {:else}
          <p class="px-2 py-4 text-center text-xs text-muted-foreground">
            <Copy id="browser.timeline.picker_empty_terminals" />
          </p>
        {/each}
      {:else}
        <button
          type="button"
          class="flex h-7 items-center gap-1.5 rounded-control px-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          onclick={() => {
            onOpenNewTab();
            onClose();
          }}
        >
          <Icon name="plus" class="size-3.5 shrink-0" />
          <span><Copy id="browser.timeline.open_tab_in_task" /></span>
        </button>
        {#each filteredTabs as tab (tab.uid)}
          {@const checked = linkedTabUids.has(tab.uid)}
          <button
            type="button"
            class={cn(
              "flex h-7 items-center gap-1.5 rounded-control px-2 text-left text-xs transition-colors hover:bg-accent",
              checked && "bg-secondary/70 font-medium",
            )}
            onclick={() => onToggleTab(tab.uid)}
          >
            {#if tab.favicon}
              <img src={tab.favicon} alt="" class="size-3.5 shrink-0 rounded-xs object-contain" />
            {:else}
              <Icon name="globe" class="size-3.5 shrink-0 text-muted-foreground" />
            {/if}
            <span class="min-w-0 flex-1 truncate">{tab.title || tab.url}</span>
            {#if checked}<Icon name="check" class="size-3.5 shrink-0 text-foreground" />{/if}
          </button>
        {:else}
          <p class="px-2 py-4 text-center text-xs text-muted-foreground">
            <Copy id="browser.timeline.picker_empty_tabs" />
          </p>
        {/each}
      {/if}
    </div>
  </FloatingSurface>
</div>
