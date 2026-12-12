<script lang="ts">
  import type { RunId } from "@t3tools/contracts";
  import { Badge, Icon, Tooltip } from "@context/ui";

  import { copy } from "../lib/copy";
  import type { Machine } from "../lib/machines";
  import type { EnvironmentId, ThreadId } from "../lib/t3";

  import MainTopbar from "./MainTopbar.svelte";
  import StatusDot from "./StatusDot.svelte";
  import Text from "./Text.svelte";
  import ThreadActions from "./ThreadActions.svelte";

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
    onArchived,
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
    onArchived?: (() => void) | undefined;
  } = $props();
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
  <ThreadActions {environmentId} {threadId} {title} {runId} {archived} {onArchived} />
</MainTopbar>
