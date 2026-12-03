<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Badge, Button, Icon, cn } from "@context/ui";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import { copyPlain } from "../copy";
  import { formatClock, formatDuration } from "./model";
  import {
    agentLinkKey,
    taskDotClass,
    taskRailClass,
    type SessionFeedEntry,
    type TaskAgentLink,
    type TaskOutlinerLink,
    type TaskTabSnapshot,
    type TimelineTask,
  } from "./types";

  const {
    entry,
    expanded,
    liveTabsByUid,
    activeBrowserTabId,
    browserActive,
    activeAgentKey,
    activeDockThreadId,
    dockOpen,
    tasksForTab,
    tasksForOutliner,
    tasksForAgent,
    onToggleExpand,
    onResumeTask,
    onPauseTask,
    onSelectTab,
    onRemoveTabFromTask,
    onAssignTab,
    onReopenSnapshot,
    onDismissSnapshot,
    onOpenOutliner,
    onUnlinkOutliner,
    onOpenAgent,
    onUnlinkAgent,
    onOpenLinkPicker,
    onNewTabInTask,
  }: {
    entry: SessionFeedEntry;
    expanded: boolean;
    liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>;
    activeBrowserTabId: number | null;
    browserActive: boolean;
    activeAgentKey: string | null;
    activeDockThreadId: string | null;
    dockOpen: boolean;
    tasksForTab: (uid: string) => readonly TimelineTask[];
    tasksForOutliner: (threadId: string) => readonly TimelineTask[];
    tasksForAgent: (envId: string, threadId: string) => readonly TimelineTask[];
    onToggleExpand: () => void;
    onResumeTask: () => void;
    onPauseTask: () => void;
    onSelectTab: (tab: BrowserTabSummary) => void;
    onRemoveTabFromTask: (tab: BrowserTabSummary, shared: boolean) => void;
    onAssignTab: (tab: BrowserTabSummary) => void;
    onReopenSnapshot: (snap: TaskTabSnapshot) => void;
    onDismissSnapshot: (url: string) => void;
    onOpenOutliner: (link: TaskOutlinerLink) => void;
    onUnlinkOutliner: (link: TaskOutlinerLink) => void;
    onOpenAgent: (link: TaskAgentLink) => void;
    onUnlinkAgent: (link: TaskAgentLink) => void;
    onOpenLinkPicker: (kind: "tabs" | "outliner" | "agents") => void;
    onNewTabInTask: () => void;
  } = $props();

  let showClosed = $state(false);

  const liveTabs = $derived(
    entry.task.tabUids.map((uid) => liveTabsByUid.get(uid)).filter((t): t is BrowserTabSummary => t !== undefined),
  );
  const itemCount = $derived(liveTabs.length + entry.task.outlinerThreads.length + entry.task.agentThreads.length);
</script>

{#if entry.gapAboveMs !== null}
  <div class="flex items-center gap-1.5 px-2 py-1 text-2xs text-muted-foreground/75">
    <span class="h-px flex-1 border-t border-dashed border-border"></span>
    <span class="tabular-nums">
      <Copy id="browser.timeline.idle_gap" params={{ duration: formatDuration(entry.gapAboveMs) }} />
    </span>
    <span class="h-px flex-1 border-t border-dashed border-border"></span>
  </div>
{/if}

<div
  class={cn(
    "rounded-control border transition-colors",
    entry.active ? "border-border bg-sidebar-accent/45" : "border-transparent hover:border-border/60",
  )}
  data-timeline-session={entry.session.id}
>
  <div class="group flex items-center gap-1 px-1.5 py-1">
    <button
      type="button"
      tabindex={-1}
      class="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
      onclick={onToggleExpand}
    >
      <span
        class={cn(
          "size-2 shrink-0 rounded-full",
          taskDotClass(entry.task.color),
          entry.active && "ring-2 ring-foreground/20",
        )}
      ></span>
      <span class="shrink-0 text-2xs text-muted-foreground tabular-nums">{formatClock(entry.session.startAt)}</span>
      <span
        class={cn(
          "min-w-0 flex-1 truncate text-xs",
          entry.active ? "font-medium text-foreground" : "text-sidebar-foreground",
        )}
      >
        {entry.task.name}
      </span>
    </button>

    {#if entry.active}
      <Badge variant="secondary" class="h-4 px-1 text-2xs tabular-nums">
        <Copy id="browser.timeline.now_badge" />
      </Badge>
    {:else}
      <span class="shrink-0 text-2xs text-muted-foreground tabular-nums group-hover:hidden">
        {formatDuration(entry.durationMs)}
      </span>
      <Button
        variant="ghost"
        size="icon-xs"
        tabindex={-1}
        aria-label={copyPlain("browser.timeline.resume_task")}
        class="hidden text-muted-foreground group-hover:inline-flex"
        onclick={(e: MouseEvent) => {
          e.stopPropagation();
          onResumeTask();
        }}
      >
        <Icon name="play" class="size-3" />
      </Button>
    {/if}

    <Button
      variant="ghost"
      size="icon-xs"
      tabindex={-1}
      aria-label={copyPlain(expanded ? "browser.timeline.collapse" : "browser.timeline.expand")}
      class="text-muted-foreground"
      onclick={onToggleExpand}
    >
      <Icon name={expanded ? "chevron-down" : "chevron-right"} class="size-3" />
    </Button>
  </div>

  {#if !expanded && itemCount > 0}
    <div class="flex flex-wrap items-center gap-1.5 pb-1.5 pl-5 pr-2 text-2xs text-muted-foreground tabular-nums">
      {#if liveTabs.length > 0}
        <span class="inline-flex items-center gap-0.5"><Icon name="globe" class="size-2.5" />{liveTabs.length}</span>
      {/if}
      {#if entry.task.outlinerThreads.length > 0}
        <span class="inline-flex items-center gap-0.5">
          <Icon name="list-tree" class="size-2.5" />{entry.task.outlinerThreads.length}
        </span>
      {/if}
      {#if entry.task.agentThreads.length > 0}
        <span class="inline-flex items-center gap-0.5">
          <Icon name="bot" class="size-2.5" />{entry.task.agentThreads.length}
        </span>
      {/if}
      {#if entry.task.closedTabs.length > 0}
        <span><Copy id="browser.timeline.closed_count" params={{ count: entry.task.closedTabs.length }} /></span>
      {/if}
    </div>
  {/if}

  {#if expanded}
    <div class={cn("ml-2.5 flex flex-col gap-0.5 border-l pl-2 pb-1.5 pr-1", taskRailClass(entry.task.color))}>
      {#each entry.task.outlinerThreads as outliner (outliner.threadId)}
        {@const others = tasksForOutliner(outliner.threadId).filter((t) => t.id !== entry.task.id)}
        {@const selected = dockOpen && activeDockThreadId === outliner.threadId}
        <div
          class={cn(
            "group/row flex h-6 items-center gap-1 rounded-control px-1 text-xs transition-colors",
            selected
              ? "bg-secondary font-medium text-secondary-foreground"
              : "text-sidebar-foreground hover:bg-sidebar-accent",
          )}
        >
          <button
            type="button"
            tabindex={-1}
            class="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
            onclick={() => onOpenOutliner(outliner)}
          >
            <Icon name="list-tree" class="size-3 shrink-0 text-muted-foreground" />
            <span class="min-w-0 flex-1 truncate">{outliner.title}</span>
          </button>
          {#if others.length > 0}
            <span class="flex shrink-0 items-center gap-0.5" aria-label={others.map((o) => o.name).join(", ")}>
              {#each others.slice(0, 3) as other (other.id)}
                <span class={cn("size-1.5 rounded-full", taskDotClass(other.color))}></span>
              {/each}
            </span>
          {/if}
          <Button
            variant="ghost"
            size="icon-xs"
            tabindex={-1}
            aria-label={copyPlain("browser.timeline.unlink_item")}
            class="opacity-0 transition-opacity group-hover/row:opacity-100"
            onclick={(e: MouseEvent) => {
              e.stopPropagation();
              onUnlinkOutliner(outliner);
            }}
          >
            <Icon name="x" class="size-3" />
          </Button>
        </div>
      {/each}

      {#each entry.task.agentThreads as agent (agentLinkKey(agent.environmentId, agent.threadId))}
        {@const key = agentLinkKey(agent.environmentId, agent.threadId)}
        {@const others = tasksForAgent(agent.environmentId, agent.threadId).filter((t) => t.id !== entry.task.id)}
        {@const selected = activeAgentKey === key}
        <div
          class={cn(
            "group/row flex h-6 items-center gap-1 rounded-control px-1 text-xs transition-colors",
            selected
              ? "bg-secondary font-medium text-secondary-foreground"
              : "text-sidebar-foreground hover:bg-sidebar-accent",
          )}
        >
          <button
            type="button"
            tabindex={-1}
            class="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
            onclick={() => onOpenAgent(agent)}
          >
            <Icon name="bot" class="size-3 shrink-0 text-muted-foreground" />
            <span class="min-w-0 flex-1 truncate">{agent.title}</span>
          </button>
          {#if others.length > 0}
            <span class="flex shrink-0 items-center gap-0.5" aria-label={others.map((o) => o.name).join(", ")}>
              {#each others.slice(0, 3) as other (other.id)}
                <span class={cn("size-1.5 rounded-full", taskDotClass(other.color))}></span>
              {/each}
            </span>
          {/if}
          <Button
            variant="ghost"
            size="icon-xs"
            tabindex={-1}
            aria-label={copyPlain("browser.timeline.unlink_item")}
            class="opacity-0 transition-opacity group-hover/row:opacity-100"
            onclick={(e: MouseEvent) => {
              e.stopPropagation();
              onUnlinkAgent(agent);
            }}
          >
            <Icon name="x" class="size-3" />
          </Button>
        </div>
      {/each}

      {#each liveTabs as tab (tab.uid)}
        {@const owners = tasksForTab(tab.uid)}
        {@const others = owners.filter((t) => t.id !== entry.task.id)}
        {@const shared = owners.length > 1}
        {@const selected = browserActive && activeBrowserTabId === tab.id}
        <div
          class={cn(
            "group/row flex h-6 items-center gap-1 rounded-control px-1 text-xs transition-colors",
            selected
              ? "bg-secondary font-medium text-secondary-foreground"
              : "text-sidebar-foreground hover:bg-sidebar-accent",
          )}
        >
          <button
            type="button"
            tabindex={-1}
            class="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
            onclick={() => onSelectTab(tab)}
          >
            {#if tab.loading}
              <Icon
                name="loader"
                class="size-3 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
              />
            {:else if tab.favicon}
              <img src={tab.favicon} alt="" class="size-3 shrink-0 rounded-xs object-contain" />
            {:else}
              <Icon name="globe" class="size-3 shrink-0 text-muted-foreground" />
            {/if}
            <span class="min-w-0 flex-1 truncate">{tab.title || tab.url}</span>
          </button>
          {#if others.length > 0}
            <span class="flex shrink-0 items-center gap-0.5" aria-label={others.map((o) => o.name).join(", ")}>
              {#each others.slice(0, 3) as other (other.id)}
                <span class={cn("size-1.5 rounded-full", taskDotClass(other.color))}></span>
              {/each}
            </span>
          {/if}
          <Button
            variant="ghost"
            size="icon-xs"
            tabindex={-1}
            aria-label={copyPlain("browser.timeline.assign_tasks")}
            class="opacity-0 transition-opacity group-hover/row:opacity-100"
            onclick={(e: MouseEvent) => {
              e.stopPropagation();
              onAssignTab(tab);
            }}
          >
            <Icon name="tag" class="size-2.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            tabindex={-1}
            aria-label={copyPlain(shared ? "browser.timeline.unlink_tab" : "browser.sidebar.close_tab")}
            class={cn("opacity-0 transition-opacity group-hover/row:opacity-100", selected && "opacity-70")}
            onclick={(e: MouseEvent) => {
              e.stopPropagation();
              onRemoveTabFromTask(tab, shared);
            }}
          >
            <Icon name="x" class="size-3" />
          </Button>
        </div>
      {/each}

      {#if entry.task.closedTabs.length > 0}
        <button
          type="button"
          tabindex={-1}
          class="flex h-5 items-center gap-1 px-1 text-2xs text-muted-foreground transition-colors hover:text-foreground"
          onclick={() => (showClosed = !showClosed)}
        >
          <Icon name={showClosed ? "chevron-down" : "chevron-right"} class="size-2.5" />
          <span class="tabular-nums">
            <Copy id="browser.timeline.closed_count" params={{ count: entry.task.closedTabs.length }} />
          </span>
        </button>
        {#if showClosed}
          {#each entry.task.closedTabs as snap (snap.url)}
            <div
              class="group/row flex h-6 items-center gap-1 rounded-control px-1 text-xs text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
            >
              <button
                type="button"
                tabindex={-1}
                class="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
                onclick={() => onReopenSnapshot(snap)}
              >
                <Icon name="rotate-ccw" class="size-2.5 shrink-0" />
                <span class="min-w-0 flex-1 truncate">{snap.title}</span>
              </button>
              <Button
                variant="ghost"
                size="icon-xs"
                tabindex={-1}
                aria-label={copyPlain("browser.timeline.dismiss_closed")}
                class="opacity-0 transition-opacity group-hover/row:opacity-100"
                onclick={(e: MouseEvent) => {
                  e.stopPropagation();
                  onDismissSnapshot(snap.url);
                }}
              >
                <Icon name="x" class="size-2.5" />
              </Button>
            </div>
          {/each}
        {/if}
      {/if}

      {#if itemCount === 0 && entry.task.closedTabs.length === 0}
        <p class="px-1 py-0.5 text-2xs text-muted-foreground">
          <Copy id="browser.timeline.empty_task" />
        </p>
      {/if}

      <div class="mt-0.5 flex items-center gap-1 pt-0.5">
        <Button
          variant="ghost"
          size="sm"
          tabindex={-1}
          class="h-5 px-1.5 text-2xs text-muted-foreground"
          onclick={onNewTabInTask}
        >
          <Icon name="plus" class="size-2.5" />
          <span><Copy id="browser.timeline.add_tab" /></span>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          tabindex={-1}
          class="h-5 px-1.5 text-2xs text-muted-foreground"
          onclick={() => onOpenLinkPicker("outliner")}
        >
          <Icon name="link" class="size-2.5" />
          <span><Copy id="browser.timeline.link_items" /></span>
        </Button>
        {#if entry.active}
          <Button
            variant="ghost"
            size="sm"
            tabindex={-1}
            class="ml-auto h-5 px-1.5 text-2xs text-muted-foreground"
            onclick={onPauseTask}
          >
            <Icon name="pause" class="size-2.5" />
            <span><Copy id="browser.timeline.pause_task" /></span>
          </Button>
        {:else}
          <Button
            variant="ghost"
            size="sm"
            tabindex={-1}
            class="ml-auto h-5 px-1.5 text-2xs text-muted-foreground"
            onclick={onResumeTask}
          >
            <Icon name="play" class="size-2.5" />
            <span><Copy id="browser.timeline.resume_task" /></span>
          </Button>
        {/if}
      </div>
    </div>
  {/if}
</div>
