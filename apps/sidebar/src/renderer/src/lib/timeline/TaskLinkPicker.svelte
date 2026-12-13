<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, FloatingSurface, Icon, cn } from "@context/ui";
  import BrowserTabFavicon from "../browser/BrowserTabFavicon.svelte";
  import { copyPlain, draftPlaceholder } from "../copy";
  import { isExactNameMatch } from "./privacy";
  import { getWorkspaceTerminalLaunchPlan } from "./terminal-actions";
  import {
    agentLinkKey,
    isTaskBrowserScoped,
    isTaskPrivate,
    taskAgentLinks,
    taskCanvasLinks,
    taskOutlinerLinks,
    taskTabUids,
    taskTerminalLinks,
    terminalLinkKey,
    type TimelineTask,
  } from "./types";
  import { useWorkspaceController } from "./workspace-controller.svelte";

  type PickerTab = "tabs" | "outliner" | "agents" | "canvas" | "terminals";

  const {
    task,
    initialTab = "outliner",
    onClose,
  }: {
    task: TimelineTask;
    initialTab?: PickerTab;
    onClose: () => void;
  } = $props();

  const ctrl = useWorkspaceController();

  let activeTab = $state<PickerTab>("outliner");
  let query = $state("");
  let creating = $state(false);
  let showTerminalTargets = $state(false);
  let inputEl = $state<HTMLInputElement | null>(null);

  const terminalPlan = $derived(
    getWorkspaceTerminalLaunchPlan({
      task,
      agentThreads: ctrl.agentThreads,
      terminals: ctrl.terminals,
    }),
  );

  // invariant-ignore: no-unreasoned-effect -- initializes tab and focuses search input when picker mounts
  $effect(() => {
    activeTab = initialTab;
    const raf = requestAnimationFrame(() => inputEl?.focus());
    return () => cancelAnimationFrame(raf);
  });

  const normalized = $derived(query.trim().toLowerCase());
  const linkedTabUids = $derived(new Set(taskTabUids(task)));
  const linkedOutlinerIds = $derived(new Set(taskOutlinerLinks(task).map((o) => o.threadId)));
  const linkedAgentKeys = $derived(new Set(taskAgentLinks(task).map((a) => agentLinkKey(a.environmentId, a.threadId))));
  const linkedCanvasIds = $derived(new Set(taskCanvasLinks(task).map((c) => c.boardId)));
  const linkedTerminalKeys = $derived(
    new Set(taskTerminalLinks(task).map((t) => terminalLinkKey(t.environmentId, t.threadId, t.terminalId))),
  );

  const filteredTabs = $derived(
    ctrl.liveTabs.filter(
      (t) => !normalized || t.title.toLowerCase().includes(normalized) || t.url.toLowerCase().includes(normalized),
    ),
  );
  const exactHiddenOutliner = $derived(
    normalized ? ctrl.hiddenOutlinerThreads.filter((t) => isExactNameMatch(query, t.title)) : [],
  );
  const filteredOutliner = $derived([
    ...exactHiddenOutliner,
    ...ctrl.outlinerThreads.filter((t) => !normalized || t.title.toLowerCase().includes(normalized)),
  ]);
  const taskPrivate = $derived(isTaskPrivate(task));
  const taskScoped = $derived(isTaskBrowserScoped(task));
  const filteredAgents = $derived(
    ctrl.agentThreads.filter(
      (a) =>
        !normalized || a.title.toLowerCase().includes(normalized) || a.projectName.toLowerCase().includes(normalized),
    ),
  );
  const filteredCanvas = $derived(
    ctrl.canvasBoards.filter((b) => !normalized || b.title.toLowerCase().includes(normalized)),
  );
  const filteredTerminals = $derived(
    ctrl.terminals.filter(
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
      !ctrl.outlinerThreads.some((t) => t.title.trim().toLowerCase() === normalized) &&
      !ctrl.hiddenOutlinerThreads.some((t) => t.title.trim().toLowerCase() === normalized),
  );
  const canCreateCanvas = $derived(
    activeTab === "canvas" &&
      query.trim().length > 0 &&
      !ctrl.canvasBoards.some((b) => b.title.trim().toLowerCase() === normalized),
  );

  const TABS: readonly {
    readonly id: PickerTab;
    readonly icon: "list-tree" | "bot" | "pen" | "globe" | "terminal";
    readonly label: string;
    readonly count: () => number;
  }[] = [
    {
      id: "outliner",
      icon: "list-tree",
      label: "browser.timeline.kind_outliner",
      count: () => linkedOutlinerIds.size,
    },
    { id: "agents", icon: "bot", label: "browser.timeline.kind_agents", count: () => linkedAgentKeys.size },
    { id: "canvas", icon: "pen", label: "browser.timeline.kind_canvas", count: () => linkedCanvasIds.size },
    { id: "tabs", icon: "globe", label: "browser.timeline.kind_tabs", count: () => linkedTabUids.size },
    {
      id: "terminals",
      icon: "terminal",
      label: "browser.timeline.kind_terminals",
      count: () => linkedTerminalKeys.size,
    },
  ];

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

  function openNewTabInTask(): void {
    if (ctrl.timeline.state.activeTaskId !== task.id) ctrl.switchTaskAndRestore(task.id);
    ctrl.openNewBrowserTab();
    onClose();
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
      {#each TABS as tab (tab.id)}
        <Button
          variant={activeTab === tab.id ? "secondary" : "ghost"}
          size="sm"
          class="h-6 flex-1 justify-center px-1 text-xs"
          onclick={() => (activeTab = tab.id)}
        >
          <Icon name={tab.icon} class="size-3" />
          <span><Copy id={tab.label} /></span>
          <span class="text-2xs text-muted-foreground tabular-nums">{tab.count()}</span>
        </Button>
      {/each}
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
            void runCreate((name) => ctrl.createOutlinerForTask(task.id, name));
          } else if (e.key === "Enter" && canCreateCanvas) {
            e.preventDefault();
            void runCreate((title) => ctrl.createCanvasForTask(task.id, title));
          }
        }}
      />
    </div>

    {#snippet linkRow(
      checked: boolean,
      title: string,
      onclick: () => void,
      iconName: "list-tree" | "bot" | "pen" | "globe" | "terminal",
      detail?: string,
      favicon?: string | null,
    )}
      <button
        type="button"
        class={cn(
          "flex h-7 items-center gap-1.5 rounded-control px-2 text-left text-xs transition-colors hover:bg-accent",
          checked && "bg-secondary/70 font-medium",
        )}
        {onclick}
      >
        {#if favicon}
          <BrowserTabFavicon src={favicon} />
        {:else}
          <Icon name={iconName} class="size-3.5 shrink-0 text-muted-foreground" />
        {/if}
        <span class="min-w-0 flex-1 truncate">{title}</span>
        {#if detail}<span class="max-w-24 shrink-0 truncate text-2xs text-muted-foreground">{detail}</span>{/if}
        {#if checked}<Icon name="check" class="size-3.5 shrink-0 text-foreground" />{/if}
      </button>
    {/snippet}

    <div class="flex max-h-64 flex-col gap-0.5 overflow-y-auto">
      {#if activeTab === "outliner"}
        {#if canCreateOutliner}
          <button
            type="button"
            disabled={creating}
            class="flex h-7 items-center gap-1.5 rounded-control px-2 text-left text-xs text-foreground transition-colors hover:bg-accent"
            onclick={() => void runCreate((name) => ctrl.createOutlinerForTask(task.id, name))}
          >
            <Icon name="plus" class="size-3.5 shrink-0 text-muted-foreground" />
            <span class="truncate"><Copy id="browser.timeline.create_outliner" params={{ name: query.trim() }} /></span>
          </button>
        {/if}
        {#each filteredOutliner as thread (thread.id)}
          {@render linkRow(
            linkedOutlinerIds.has(thread.id),
            thread.title,
            () => ctrl.timeline.toggleSurface(task.id, { kind: "outliner", threadId: thread.id, title: thread.title }),
            "list-tree",
          )}
        {:else}
          {#if !canCreateOutliner}
            <p class="px-2 py-4 text-center text-xs text-muted-foreground">
              <Copy id="browser.timeline.picker_empty_outliner" />
            </p>
          {/if}
        {/each}
      {:else if activeTab === "agents"}
        {#each filteredAgents as agent (agent.key)}
          {@render linkRow(
            linkedAgentKeys.has(agent.key),
            agent.title,
            () =>
              ctrl.timeline.toggleSurface(task.id, {
                kind: "agent",
                environmentId: agent.environmentId,
                threadId: agent.threadId,
                title: agent.title,
              }),
            "bot",
            agent.projectName,
          )}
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
            onclick={() => void runCreate((title) => ctrl.createCanvasForTask(task.id, title))}
          >
            <Icon name="plus" class="size-3.5 shrink-0 text-muted-foreground" />
            <span class="truncate"><Copy id="browser.timeline.create_canvas" params={{ name: query.trim() }} /></span>
          </button>
        {/if}
        {#each filteredCanvas as board (board.id)}
          {@render linkRow(
            linkedCanvasIds.has(board.id),
            board.title,
            () => ctrl.timeline.toggleSurface(task.id, { kind: "canvas", boardId: board.id, title: board.title }),
            "pen",
          )}
        {:else}
          {#if !canCreateCanvas}
            <p class="px-2 py-4 text-center text-xs text-muted-foreground">
              <Copy id="browser.timeline.picker_empty_canvas" />
            </p>
          {/if}
        {/each}
      {:else if activeTab === "terminals"}
        {@const defTarget = terminalPlan.defaultTarget}
        <div class="flex items-center gap-0.5">
          <button
            type="button"
            class="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-control px-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            onclick={() => {
              void ctrl.createTerminalForTask(task.id, defTarget ?? undefined);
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
                  void ctrl.createTerminalForTask(task.id, target);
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
        {#each filteredTerminals as term (term.key)}
          {@render linkRow(
            linkedTerminalKeys.has(term.key),
            term.title,
            () =>
              ctrl.timeline.toggleSurface(task.id, {
                kind: "terminal",
                environmentId: term.environmentId,
                threadId: term.threadId,
                terminalId: term.terminalId,
                cwd: term.cwd,
                title: term.title,
              }),
            "terminal",
            term.machineLabel,
          )}
        {:else}
          <p class="px-2 py-4 text-center text-xs text-muted-foreground">
            <Copy id="browser.timeline.picker_empty_terminals" />
          </p>
        {/each}
      {:else}
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={taskScoped}
          class="mb-1 flex items-start gap-2 rounded-control border border-border bg-muted/30 px-2 py-1.5 text-left transition-colors hover:bg-muted/60"
          onclick={() => ctrl.toggleTaskBrowserSession(task.id)}
        >
          <span
            aria-hidden="true"
            class={cn(
              "mt-0.5 flex size-3.5 shrink-0 items-center justify-center rounded-sm border transition-colors",
              taskScoped ? "border-foreground bg-foreground text-background" : "border-foreground/30 bg-transparent",
            )}
          >
            {#if taskScoped}
              <Icon name="check" class="size-2.5" strokeWidth={2.75} />
            {/if}
          </span>
          <span class="flex min-w-0 flex-1 flex-col">
            <span class="text-xs font-medium text-foreground">
              <Copy id="browser.session.toggle_label" />
            </span>
            <span class="text-2xs text-muted-foreground">
              <Copy
                id={taskScoped
                  ? taskPrivate
                    ? "browser.session.picker_sub_scoped_private"
                    : "browser.session.picker_sub_scoped"
                  : taskPrivate
                    ? "browser.session.picker_sub_shared_private"
                    : "browser.session.picker_sub_shared"}
              />
            </span>
          </span>
        </button>
        <button
          type="button"
          class="flex h-7 items-center gap-1.5 rounded-control px-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          onclick={openNewTabInTask}
        >
          <Icon name="plus" class="size-3.5 shrink-0" />
          <span><Copy id="browser.timeline.open_tab_in_task" /></span>
        </button>
        {#each filteredTabs as tab (tab.uid)}
          {@render linkRow(
            linkedTabUids.has(tab.uid),
            tab.title || tab.url,
            () => ctrl.timeline.toggleSurface(task.id, { kind: "browser", tabUid: tab.uid }),
            "globe",
            undefined,
            tab.favicon,
          )}
        {:else}
          <p class="px-2 py-4 text-center text-xs text-muted-foreground">
            <Copy id="browser.timeline.picker_empty_tabs" />
          </p>
        {/each}
      {/if}
    </div>
  </FloatingSurface>
</div>
