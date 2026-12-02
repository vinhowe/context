<script lang="ts">
  import Archive from "@lucide/svelte/icons/archive";
  import ArchiveRestore from "@lucide/svelte/icons/archive-restore";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";

  import { copy, plain } from "../lib/copy";
  import type { SidebarProjectGroup, SidebarThreadEntry } from "../lib/sidebarSections";
  import { cn } from "@context/ui";
  import StatusDot from "./StatusDot.svelte";
  import Text from "./Text.svelte";
  import ThreadRenameInput from "./ThreadRenameInput.svelte";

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
</script>

<section class="mt-2">
  <h3
    class="truncate px-3 pb-1 text-[0.625rem] font-medium tracking-wider text-muted-foreground uppercase"
    title={group.project.workspaceRoot}
  >
    {group.project.title}
  </h3>

  {#each group.entries as entry (entry.key)}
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
        <StatusDot status={entry.thread.status} />
        <ThreadRenameInput
          title={entry.thread.title}
          onCommit={(nextTitle: string) => onCommitRename(entry, nextTitle)}
          onCancel={onCancelRename}
        />
      </div>
    {:else}
      <button
        type="button"
        class={cn(
          "flex h-7 w-full items-center gap-2 border-l-2 border-transparent px-2.5 text-left text-xs hover:bg-sidebar-accent/60",
          entry.key === opened && "bg-sidebar-accent text-sidebar-accent-foreground",
          entry.key === menuTargetKey && entry.key !== opened && "bg-sidebar-accent/70",
          cursorBorder(entry.key),
        )}
        data-nav-id={entry.key}
        data-cursor={entry.key === cursor || undefined}
        tabindex="-1"
        onclick={() => onOpenThread(entry)}
        oncontextmenu={(event) => onContextMenu(entry, event)}
      >
        <StatusDot status={entry.thread.status} />
        <span class="truncate">{entry.thread.title}</span>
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
        "mt-0.5 flex h-6 w-full items-center gap-1.5 border-l-2 border-transparent px-2.5 text-left text-[0.6875rem] text-muted-foreground hover:bg-sidebar-accent/50 hover:text-sidebar-foreground",
        cursorBorder(group.archiveKey),
      )}
      data-nav-id={group.archiveKey}
      data-cursor={group.archiveKey === cursor || undefined}
      data-archive-toggle={group.project.id}
      aria-expanded={archiveExpanded}
      tabindex="-1"
      onclick={() => onToggleArchive(group.archiveKey)}
    >
      <ChevronRight class={cn("size-3 shrink-0 transition-transform", archiveExpanded && "rotate-90")} />
      <Archive class="size-3 shrink-0" />
      <span class="truncate"><Text text={copy("agents.sidebar.archived_section")} /></span>
      <span class="ml-auto shrink-0 text-[0.625rem] tabular-nums">{group.archivedEntries.length}</span>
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
                <ThreadRenameInput
                  title={entry.thread.title}
                  onCommit={(nextTitle: string) => onCommitRename(entry, nextTitle)}
                  onCancel={onCancelRename}
                />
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
              <button
                type="button"
                class="flex size-5 shrink-0 items-center justify-center rounded-control text-muted-foreground opacity-0 transition-opacity hover:bg-sidebar-accent hover:text-sidebar-foreground group-hover/archived:opacity-100"
                tabindex="-1"
                title={plain(copy("agents.sidebar.unarchive"))}
                aria-label={plain(copy("agents.sidebar.unarchive"))}
                data-action="unarchive-thread"
                onclick={() => onUnarchive(entry)}
              >
                <ArchiveRestore class="size-3" />
              </button>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
  {/if}
</section>
