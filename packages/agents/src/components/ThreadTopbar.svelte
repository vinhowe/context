<script lang="ts">
  import type { RunId } from "@t3tools/contracts";
  import { Badge, Button, Icon, Kbd, Tooltip } from "@context/ui";

  import { nav } from "../keys/nav.svelte";
  import { copy, plain } from "../lib/copy";
  import type { Machine } from "../lib/machines";
  import { route } from "../lib/route.svelte";
  import { archiveThread, interrupt, unarchiveThread, type EnvironmentId, type ThreadId } from "../lib/t3";

  import MainTopbar from "./MainTopbar.svelte";
  import StatusDot from "./StatusDot.svelte";
  import Text from "./Text.svelte";

  const {
    environmentId,
    threadId,
    title,
    status,
    branch,
    worktreePath,
    remote,
    runId,
    archived,
  }: {
    environmentId: EnvironmentId;
    threadId: ThreadId;
    title: string | undefined;
    status: string;
    branch: string | null | undefined;
    worktreePath: string | null | undefined;
    remote: Machine | undefined;
    runId: RunId | null;
    archived: boolean;
  } = $props();

  async function archive() {
    await archiveThread(environmentId, threadId);
    route.openNew();
  }

  async function unarchive() {
    await unarchiveThread(environmentId, threadId);
    if (title) nav.message = copy("agents.sidebar.unarchived", { title });
  }
</script>

<MainTopbar class="gap-2">
  <div class="flex min-w-0 flex-1 items-center gap-2">
    <StatusDot {status} />
    <h1 class="min-w-0 truncate text-xs font-semibold">
      {#if title !== undefined}{title}{:else}<Text text={copy("agents.thread.untitled")} />{/if}
    </h1>
    {#if branch}
      <Tooltip
        label={worktreePath ?? undefined}
        disabled={!worktreePath}
        side="bottom"
        class="hidden max-w-36 @[38rem]:inline-flex"
      >
        <Badge variant="outline" class="max-w-full truncate" data-worktree-badge={worktreePath ? "" : undefined}>
          <Icon name="git-branch" class="size-3 shrink-0" />
          <span class="truncate">{branch}</span>
        </Badge>
      </Tooltip>
    {/if}
    {#if remote}
      <Tooltip
        label={remote.address ?? undefined}
        disabled={!remote.address}
        side="bottom"
        class="hidden max-w-32 @[34rem]:inline-flex"
      >
        <Badge variant="secondary" class="max-w-full truncate" data-machine-badge>
          <Text text={copy("agents.thread.on_machine", { machine: remote.label })} />
        </Badge>
      </Tooltip>
    {/if}
  </div>
  <div data-no-drag class="flex shrink-0 items-center gap-1">
    {#if runId !== null}
      <Button
        variant="destructive"
        size="sm"
        tabindex={-1}
        data-action="stop"
        onclick={() => interrupt(environmentId, threadId, runId)}
      >
        <Icon name="square" /><Text text={copy("agents.thread.stop")} />
        <Kbd class="hidden @[34rem]:inline-flex">Ctrl+C</Kbd>
      </Button>
    {/if}
    {#if archived}
      <Tooltip label={plain(copy("agents.thread.unarchive"))} side="bottom" align="end">
        <Button
          variant="ghost"
          size="sm"
          tabindex={-1}
          aria-label={plain(copy("agents.thread.unarchive"))}
          onclick={unarchive}
        >
          <Icon name="archive-restore" /><span class="hidden @[28rem]:inline">
            <Text text={copy("agents.thread.unarchive")} />
          </span>
        </Button>
      </Tooltip>
    {:else}
      <Tooltip label={plain(copy("agents.thread.archive"))} side="bottom" align="end">
        <Button
          variant="ghost"
          size="sm"
          tabindex={-1}
          aria-label={plain(copy("agents.thread.archive"))}
          onclick={archive}
        >
          <Icon name="archive" /><span class="hidden @[28rem]:inline">
            <Text text={copy("agents.thread.archive")} />
          </span>
        </Button>
      </Tooltip>
    {/if}
  </div>
</MainTopbar>
