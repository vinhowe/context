<script lang="ts">
  import * as Option from "effect/Option";
  import { tick } from "svelte";
  import { SvelteSet } from "svelte/reactivity";

  import { nav } from "../keys/nav.svelte";
  import { entryAtMiddle, isVisible, reveal } from "../keys/reveal";
  import { providerSupportsRollback } from "../lib/checkpointRewind";
  import { CheckpointRewindController } from "../lib/checkpointRewind.svelte";
  import { expandable, itemText } from "../lib/transcript";
  import {
    activeRunId,
    archiveThread,
    cancelQueuedRun,
    interrupt,
    pendingRequests,
    promoteQueuedToSteer,
    providers,
    queuedMessages,
    sendMessage,
    shellView,
    threadState,
    unarchiveThread,
    type ChatAttachment,
    type EnvironmentId,
    type ThreadId,
  } from "../lib/t3";
  import type { RunId } from "@t3tools/contracts";
  import { machines } from "../lib/machines";
  import { copy, isCopy, plain } from "../lib/copy";
  import { route } from "../lib/route.svelte";

  import { Badge, Button, Icon, Kbd, Tooltip, cn, watch } from "@context/ui";
  import Composer from "./Composer.svelte";
  import Item from "./Item.svelte";
  import MainTopbar from "./MainTopbar.svelte";
  import QueuedMessages from "./QueuedMessages.svelte";
  import Text from "./Text.svelte";
  import Requests from "./Requests.svelte";
  import StatusDot from "./StatusDot.svelte";

  const { environmentId, threadId }: { environmentId: EnvironmentId; threadId: ThreadId } = $props();

  const detail = $derived(threadState(environmentId, threadId));
  const projection = $derived(Option.getOrUndefined(detail.data));
  /** Named in the header when the thread runs somewhere other than this app's own machine. */
  const remote = $derived(machines().find((machine) => machine.id === environmentId && machine.kind !== "local"));
  const shell = $derived(shellView(environmentId));
  const shellThread = $derived(
    shell.threads.find((t) => t.id === threadId) ?? shell.archivedThreads.find((t) => t.id === threadId),
  );
  const archived = $derived(Boolean(shellThread?.archivedAt ?? projection?.thread.archivedAt));
  const project = $derived(shellThread ? shell.projects.find((p) => p.id === shellThread.projectId) : undefined);
  const workspaceRoot = $derived(
    shellThread?.worktreePath ?? projection?.thread.worktreePath ?? project?.workspaceRoot ?? null,
  );
  const title = $derived(shellThread?.title ?? projection?.thread.title);
  const items = $derived(projection?.visibleTurnItems ?? []);
  const ids = $derived(items.map((entry) => entry.sourceItemId as string));
  const runId = $derived(activeRunId(detail));
  const queued = $derived(queuedMessages(detail));
  const requests = $derived(pendingRequests(detail));
  const error = $derived(Option.getOrUndefined(detail.error));
  const cursor = $derived(nav.cursor("transcript"));
  const active = $derived(nav.isActive("transcript"));
  /** Collapsible items the reader has opened, by item id. */
  const expanded = new SvelteSet<string>();
  const rewindCtrl = new CheckpointRewindController();
  const worktreePath = $derived(shellThread?.worktreePath ?? projection?.thread.worktreePath ?? null);
  const supportsConversationRollback = $derived(
    providerSupportsRollback(
      providers(environmentId),
      shellThread?.providerInstanceId ?? projection?.thread.providerInstanceId,
    ),
  );
  const rewindEnv = $derived({
    environmentId,
    threadId,
    projection,
    worktreePath,
    runId,
    supportsConversationRollback,
  });
  const rewindContext = $derived(rewindCtrl.context(rewindEnv));

  watch(
    () => [environmentId, threadId, runId] as const,
    () => rewindCtrl.reset(),
  );

  let scroller: HTMLElement | undefined = $state();
  let pinned = true;

  function onScroll() {
    if (!scroller) return;
    pinned = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
  }

  // Follow new output while the reader is at the bottom; leave them alone once they scroll up.
  $effect.pre(() => {
    // Reading the items is what makes new output run this.
    if (items.length === 0 || !pinned) return;
    void tick().then(() => scroller?.scrollTo({ top: scroller.scrollHeight }));
  });

  function itemFor(id: string | null) {
    return items.find((entry) => entry.sourceItemId === id)?.item;
  }

  /** Scrolls the pane; a cursor left off screen moves to what the reader now sees. */
  function scrollBy(delta: number) {
    if (!scroller) return;
    scroller.scrollTop += delta;
    if (cursor !== null && isVisible(scroller, cursor)) return;
    const middle = entryAtMiddle(scroller);
    if (middle !== null) nav.place("transcript", middle);
  }

  function toggle(id: string, open: boolean) {
    if (open) expanded.add(id);
    else expanded.delete(id);
  }

  function yank(id: string | null) {
    const item = itemFor(id);
    if (!item) return;
    navigator.clipboard.writeText(itemText(item)).then(
      () => (nav.message = copy("agents.thread.copied")),
      (cause: unknown) => {
        const error = cause instanceof Error ? cause.message : String(cause);
        nav.message = copy("agents.thread.copy_failed", { error });
      },
    );
  }

  $effect(() =>
    nav.register("transcript", {
      ids: () => ids,
      follow: true,
      reveal: (id) => {
        if (!scroller) return;
        if (id === ids.at(-1)) scroller.scrollTo({ top: scroller.scrollHeight });
        else reveal(scroller, id);
      },
      actions: {
        toggle: (id) => {
          const item = itemFor(id);
          if (id !== null && item && expandable(item)) toggle(id, !expanded.has(id));
        },
        expandAll: () => {
          for (const entry of items) if (expandable(entry.item)) expanded.add(entry.sourceItemId);
        },
        collapseAll: () => expanded.clear(),
        yank,
        rewind: (id) =>
          rewindCtrl.triggerFromKeyboard(
            items.find((entry) => entry.sourceItemId === id),
            rewindEnv,
          ),
        halfPageDown: (_id, count) => scrollBy(((scroller?.clientHeight ?? 0) / 2) * count),
        halfPageUp: (_id, count) => scrollBy((-(scroller?.clientHeight ?? 0) / 2) * count),
        lineDown: (_id, count) => scrollBy(40 * count),
        lineUp: (_id, count) => scrollBy(-40 * count),
      },
    }),
  );

  // Ctrl+C stops the turn only while one is running.
  watch(
    () => runId,
    (run) => {
      if (run === null) return;
      const unregister = nav.registerGlobal("stop", () => {
        nav.message = copy("agents.thread.stopping");
        interrupt(environmentId, threadId, run).catch((cause: unknown) => {
          const error = cause instanceof Error ? cause.message : String(cause);
          nav.message = copy("agents.thread.stop_failed", { error });
        });
      });
      return () => {
        unregister();
        if (isCopy(nav.message, "agents.thread.stopping")) nav.message = copy("agents.thread.stopped");
      };
    },
  );

  async function archive() {
    await archiveThread(environmentId, threadId);
    route.openNew();
  }

  function steerQueued(queuedRunId: RunId) {
    if (runId === null) return;
    promoteQueuedToSteer(environmentId, threadId, queuedRunId, runId).catch((cause: unknown) => {
      const message = cause instanceof Error ? cause.message : String(cause);
      nav.message = copy("agents.thread.steer_failed", { error: message });
    });
  }

  function cancelQueued(queuedRunId: RunId) {
    cancelQueuedRun(environmentId, threadId, queuedRunId).catch((cause: unknown) => {
      const message = cause instanceof Error ? cause.message : String(cause);
      nav.message = copy("agents.thread.cancel_queued_failed", { error: message });
    });
  }

  async function unarchive() {
    await unarchiveThread(environmentId, threadId);
    if (title) nav.message = copy("agents.sidebar.unarchived", { title });
  }
</script>

<MainTopbar class="gap-2">
  <div class="flex min-w-0 flex-1 items-center gap-2">
    <StatusDot status={shellThread?.status ?? "idle"} />
    <h1 class="min-w-0 truncate text-xs font-semibold">
      {#if title !== undefined}{title}{:else}<Text text={copy("agents.thread.untitled")} />{/if}
    </h1>
    {#if shellThread?.modelSelection.model}
      <Badge variant="outline" class="hidden max-w-36 truncate @[34rem]:inline-flex">
        {shellThread.modelSelection.model}
      </Badge>
    {/if}
    {#if shellThread?.branch}
      <Tooltip
        label={shellThread.worktreePath ?? undefined}
        disabled={!shellThread.worktreePath}
        side="bottom"
        class="hidden max-w-36 @[38rem]:inline-flex"
      >
        <Badge
          variant="outline"
          class="max-w-full truncate"
          data-worktree-badge={shellThread.worktreePath ? "" : undefined}
        >
          <Icon name="git-branch" class="size-3 shrink-0" />
          <span class="truncate">{shellThread.branch}</span>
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

<div
  class="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto"
  role="log"
  data-active={active || undefined}
  bind:this={scroller}
  onscroll={onScroll}
  onpointerdown={() => nav.focus("transcript")}
>
  <div class="mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-3 px-4 py-4 sm:px-6 sm:py-5">
    {#if detail.status === "empty" || detail.status === "synchronizing"}
      {#if items.length === 0}<p class="text-muted-foreground"><Text text={copy("agents.loading")} /></p>{/if}
    {/if}
    {#if detail.status === "deleted"}
      <p class="text-muted-foreground"><Text text={copy("agents.thread.deleted")} /></p>
    {/if}
    {#if error}<p class="text-destructive">{error}</p>{/if}
    {#each items as entry (entry.sourceItemId)}
      <div
        class={cn(
          "relative flex min-w-0 flex-col before:absolute before:inset-y-0 before:-left-3 before:w-0.5",
          entry.sourceItemId === cursor && (active ? "before:bg-primary" : "before:bg-muted-foreground/30"),
        )}
        role="article"
        data-nav-id={entry.sourceItemId}
        data-cursor={entry.sourceItemId === cursor || undefined}
        onpointerdown={() => nav.point("transcript", entry.sourceItemId)}
      >
        <Item
          item={entry.item}
          visibility={entry.visibility}
          {environmentId}
          {threadId}
          {workspaceRoot}
          expanded={expanded.has(entry.sourceItemId)}
          onToggle={(open: boolean) => toggle(entry.sourceItemId, open)}
          rewind={entry.item.type === "checkpoint" ? rewindContext : undefined}
        />
      </div>
    {/each}
  </div>
</div>

<Requests {environmentId} {threadId} {requests} />
<QueuedMessages {queued} {runId} onSteer={steerQueued} onCancel={cancelQueued} />
<Composer
  {environmentId}
  draftKey={threadId}
  placeholder={copy(runId === null ? "agents.composer.message" : "agents.composer.running")}
  sendLabel={runId === null ? undefined : copy("agents.composer.queue_action")}
  sendKind={runId === null ? "send" : "queue"}
  onSend={(text: string, attachments: readonly ChatAttachment[]) =>
    sendMessage(environmentId, threadId, { text, mode: runId === null ? "start" : "queue", attachments })}
  alternate={runId === null
    ? undefined
    : {
        label: copy("agents.composer.steer"),
        kind: "steer",
        onSend: (text: string, attachments: readonly ChatAttachment[]) =>
          sendMessage(environmentId, threadId, { text, mode: "steer", attachments }),
      }}
/>
