<script lang="ts">
  import { Icon, Tooltip, afterFocusLoss, cn } from "@context/ui";

  import { nav } from "../keys/nav.svelte";
  import { copy, plain } from "../lib/copy";
  import type { SidebarProjectGroup, SidebarThreadEntry } from "../lib/sidebarSections";
  import { agentStatusVisual, type AgentThreadStatus } from "../lib/threadStatus";
  import StatusDot from "./StatusDot.svelte";
  import Text from "./Text.svelte";

  const {
    group,
    opened,
    cursor,
    active,
    archiveExpanded,
    renamingKey,
    menuTargetKey,
    onOpenThread,
    onToggleArchive,
    onUnarchive,
    onContextMenu,
    onCommitRename,
    onCancelRename,
  }: {
    group: SidebarProjectGroup;
    opened: string | null;
    cursor: string | null;
    active: boolean;
    archiveExpanded: boolean;
    renamingKey: string | null;
    menuTargetKey: string | null;
    onOpenThread: (entry: SidebarThreadEntry) => void;
    onToggleArchive: (archiveKey: string) => void;
    onUnarchive: (entry: SidebarThreadEntry) => void;
    onContextMenu: (entry: SidebarThreadEntry, event: MouseEvent) => void;
    onCommitRename: (entry: SidebarThreadEntry, nextTitle: string) => void;
    onCancelRename: () => void;
  } = $props();

  const cursorBorder = (id: string) => id === cursor && (active ? "border-primary" : "border-muted-foreground/40");

  function renameInputAction(node: HTMLInputElement, entry: SidebarThreadEntry) {
    let settled = false;
    node.value = entry.thread.title;
    node.focus();
    node.select();

    const commit = (restoreFocus: boolean) => {
      if (settled) return;
      settled = true;
      onCommitRename(entry, node.value);
      if (restoreFocus) nav.leaveEditor();
    };
    const cancel = () => {
      if (settled) return;
      settled = true;
      onCancelRename();
      nav.leaveEditor();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        commit(true);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }
    };
    const onBlur = (event: FocusEvent) => afterFocusLoss(node, event, () => commit(false));
    node.addEventListener("keydown", onKeyDown);
    node.addEventListener("blur", onBlur);
    return {
      destroy() {
        node.removeEventListener("keydown", onKeyDown);
        node.removeEventListener("blur", onBlur);
      },
    };
  }
</script>

{#snippet renameInput(entry: SidebarThreadEntry)}
  <input
    use:renameInputAction={entry}
    type="text"
    aria-label={plain(copy("agents.sidebar.rename_label"))}
    data-thread-rename-input
    class="h-5 min-w-0 flex-1 rounded-control border border-primary bg-background px-1.5 text-xs text-foreground outline-none"
    onclick={(event) => event.stopPropagation()}
    onpointerdown={(event) => event.stopPropagation()}
    oncontextmenu={(event) => event.stopPropagation()}
  />
{/snippet}

<section class="mt-2">
  <Tooltip label={group.project.workspaceRoot} side="bottom" align="start" class="flex w-full min-w-0">
    <h3 class="w-full truncate px-3 pb-1 text-3xs font-medium tracking-wider text-muted-foreground uppercase">
      {group.project.title}
    </h3>
  </Tooltip>

  {#each group.entries as entry (entry.key)}
    {@const status: AgentThreadStatus = entry.status ?? "idle"}
    {@const visual = agentStatusVisual(status)}
    {@const question = status === "input" ? (entry.questionPreview ?? null) : null}
    {#if entry.key === renamingKey}
      <div
        class={cn(
          "flex h-7 w-full items-center gap-2 border-l-2 border-transparent px-2.5 text-left text-xs",
          entry.key === opened && "bg-sidebar-accent text-sidebar-accent-foreground",
          cursorBorder(entry.key),
        )}
        data-nav-id={entry.key}
        data-cursor={entry.key === cursor || undefined}
      >
        <StatusDot {status} />
        {@render renameInput(entry)}
      </div>
    {:else}
      <button
        type="button"
        class={cn(
          "group/thread flex min-h-7 w-full items-start gap-2 border-l-2 border-transparent px-2.5 py-1 text-left text-xs hover:bg-sidebar-accent/60",
          entry.key === opened && "bg-sidebar-accent text-sidebar-accent-foreground",
          entry.key === menuTargetKey && entry.key !== opened && "bg-sidebar-accent/70",
          cursorBorder(entry.key),
        )}
        data-nav-id={entry.key}
        data-cursor={entry.key === cursor || undefined}
        data-thread-status={status}
        tabindex="-1"
        onclick={() => onOpenThread(entry)}
        oncontextmenu={(event) => onContextMenu(entry, event)}
      >
        <span class="flex h-4.5 w-3 shrink-0 items-center justify-center">
          <StatusDot {status} />
        </span>
        <span class="flex min-w-0 flex-1 flex-col">
          <span class="flex min-w-0 items-baseline gap-1.5">
            <span
              class={cn(
                "min-w-0 flex-1 truncate tracking-tight",
                visual.emphasis === "strong"
                  ? "text-foreground"
                  : entry.key === opened
                    ? "text-sidebar-accent-foreground"
                    : "text-muted-foreground group-hover/thread:text-foreground",
              )}
            >
              {entry.thread.title}
            </span>
            {#if entry.thread.pinnedAt}
              <Icon name="pin" class="size-3 shrink-0 self-center text-muted-foreground" />
            {/if}
          </span>
          {#if question}
            <Tooltip label={question.text} side="right" class="mt-0.5 block w-full min-w-0">
              <span
                class="line-clamp-2 border-l-2 border-warning/50 pl-1.5 text-2xs/snug break-words text-muted-foreground"
                data-question-preview
              >
                {question.text}
              </span>
            </Tooltip>
            {#if question.extraCount > 0}
              <span class="pl-2 text-3xs font-medium text-warning">
                <Text text={copy("agents.sidebar.more_questions", { count: question.extraCount })} />
              </span>
            {/if}
          {/if}
        </span>
      </button>
    {/if}
  {/each}

  {#if group.entries.length === 0 && group.archivedEntries.length === 0}
    <p class="px-3 py-1 text-muted-foreground"><Text text={copy("agents.sidebar.no_threads")} /></p>
  {/if}

  {#if group.archivedEntries.length > 0}
    <button
      type="button"
      class={cn(
        "mt-0.5 flex h-6 w-full items-center gap-1.5 border-l-2 border-transparent px-2.5 text-left text-2xs text-muted-foreground hover:bg-sidebar-accent/50 hover:text-sidebar-foreground",
        cursorBorder(group.archiveKey),
      )}
      data-nav-id={group.archiveKey}
      data-cursor={group.archiveKey === cursor || undefined}
      data-archive-toggle={group.project.id}
      aria-expanded={archiveExpanded}
      tabindex="-1"
      onclick={() => onToggleArchive(group.archiveKey)}
    >
      <Icon name="chevron-right" class={cn("size-3 shrink-0 transition-transform", archiveExpanded && "rotate-90")} />
      <Icon name="archive" class="size-3 shrink-0" />
      <span class="truncate"><Text text={copy("agents.sidebar.archived_section")} /></span>
      <span class="ml-auto shrink-0 text-3xs tabular-nums">{group.archivedEntries.length}</span>
    </button>

    {#if archiveExpanded}
      <div class="pl-2">
        {#each group.archivedEntries as entry (entry.key)}
          <div
            class={cn(
              "group/archived flex h-7 w-full items-center gap-1 border-l-2 border-transparent pr-1.5 hover:bg-sidebar-accent/60",
              entry.key === opened && "bg-sidebar-accent text-sidebar-accent-foreground",
              entry.key === menuTargetKey && entry.key !== opened && "bg-sidebar-accent/70",
              cursorBorder(entry.key),
            )}
            data-nav-id={entry.key}
            data-cursor={entry.key === cursor || undefined}
          >
            {#if entry.key === renamingKey}
              <div class="flex h-full min-w-0 flex-1 items-center gap-2 pl-2 text-xs">
                <StatusDot status={entry.thread.status} />
                {@render renameInput(entry)}
              </div>
            {:else}
              <button
                type="button"
                class={cn(
                  "flex h-full min-w-0 flex-1 items-center gap-2 pl-2 text-left text-xs",
                  entry.key === opened ? "text-sidebar-accent-foreground" : "text-muted-foreground",
                )}
                tabindex="-1"
                onclick={() => onOpenThread(entry)}
                oncontextmenu={(event) => onContextMenu(entry, event)}
              >
                <StatusDot status={entry.thread.status} />
                <span class="truncate">{entry.thread.title}</span>
              </button>
              <Tooltip label={plain(copy("agents.sidebar.unarchive"))} side="top" align="end">
                <button
                  type="button"
                  class="flex size-5 shrink-0 items-center justify-center rounded-control text-muted-foreground opacity-0 transition-opacity hover:bg-sidebar-accent hover:text-sidebar-foreground group-hover/archived:opacity-100"
                  tabindex="-1"
                  aria-label={plain(copy("agents.sidebar.unarchive"))}
                  data-action="unarchive-thread"
                  onclick={() => onUnarchive(entry)}
                >
                  <Icon name="archive-restore" class="size-3" />
                </button>
              </Tooltip>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
  {/if}
</section>
