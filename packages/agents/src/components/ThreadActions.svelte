<script lang="ts">
  import * as Option from "effect/Option";
  import { Button, Icon, Tooltip, cn } from "@context/ui";

  import { nav } from "../keys/nav.svelte";
  import { copy, plain } from "../lib/copy";
  import { route } from "../lib/route.svelte";
  import { archiveThread, shellView, threadState, unarchiveThread, type EnvironmentId, type ThreadId } from "../lib/t3";
  import Text from "./Text.svelte";

  /**
   * Thread archive/unarchive action strip shared between single-pane `ThreadTopbar` and
   * split-view `WorkspacePane` headers. When `archived` / `title` are omitted, derives them
   * directly from the live thread atom and shell summary.
   */
  const {
    environmentId,
    threadId,
    title: titleProp,
    archived: archivedProp,
    compact = false,
    onArchived,
  }: {
    environmentId: EnvironmentId;
    threadId: ThreadId;
    title?: string | undefined;
    archived?: boolean | undefined;
    compact?: boolean | undefined;
    onArchived?: (() => void) | undefined;
  } = $props();

  const needsDetail = $derived(archivedProp === undefined || titleProp === undefined);
  const detail = $derived(needsDetail ? threadState(environmentId, threadId) : null);
  const projection = $derived(detail ? Option.getOrUndefined(detail.data) : undefined);
  const shellThread = $derived.by(() => {
    if (!needsDetail) return undefined;
    const shell = shellView(environmentId);
    return shell.threads.find((t) => t.id === threadId) ?? shell.archivedThreads.find((t) => t.id === threadId);
  });

  const resolvedTitle = $derived(titleProp ?? shellThread?.title ?? projection?.thread.title);
  const resolvedArchived = $derived(archivedProp ?? Boolean(shellThread?.archivedAt ?? projection?.thread.archivedAt));

  async function handleArchive(event: MouseEvent): Promise<void> {
    event.stopPropagation();
    await archiveThread(environmentId, threadId);
    if (onArchived) onArchived();
    else route.openNew();
  }

  async function handleUnarchive(event: MouseEvent): Promise<void> {
    event.stopPropagation();
    await unarchiveThread(environmentId, threadId);
    if (resolvedTitle) nav.message = copy("agents.sidebar.unarchived", { title: resolvedTitle });
  }
</script>

<div data-no-drag class={cn("flex shrink-0 items-center", compact ? "gap-0.5" : "gap-1")}>
  {#if resolvedArchived}
    <Tooltip label={plain(copy("agents.thread.unarchive"))} side="bottom" align="end">
      <Button
        variant="ghost"
        size={compact ? "icon-xs" : "sm"}
        tabindex={-1}
        data-action="unarchive"
        aria-label={plain(copy("agents.thread.unarchive"))}
        class={cn(compact && "text-muted-foreground")}
        onclick={handleUnarchive}
      >
        <Icon name="archive-restore" class={cn(compact && "size-3")} />
        {#if !compact}
          <span class="hidden @[28rem]:inline"><Text text={copy("agents.thread.unarchive")} /></span>
        {/if}
      </Button>
    </Tooltip>
  {:else}
    <Tooltip label={plain(copy("agents.thread.archive"))} side="bottom" align="end">
      <Button
        variant="ghost"
        size={compact ? "icon-xs" : "sm"}
        tabindex={-1}
        data-action="archive"
        aria-label={plain(copy("agents.thread.archive"))}
        class={cn(compact && "text-muted-foreground")}
        onclick={handleArchive}
      >
        <Icon name="archive" class={cn(compact && "size-3")} />
        {#if !compact}
          <span class="hidden @[28rem]:inline"><Text text={copy("agents.thread.archive")} /></span>
        {/if}
      </Button>
    </Tooltip>
  {/if}
</div>
