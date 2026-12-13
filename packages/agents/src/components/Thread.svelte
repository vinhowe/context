<script lang="ts">
  import * as Option from "effect/Option";
  import { tick, untrack } from "svelte";
  import { SvelteSet } from "svelte/reactivity";

  import { nav } from "../keys/nav.svelte";
  import { entryAtMiddle, isVisible, reveal } from "../keys/reveal";
  import { CheckpointRewindController, providerSupportsRollback } from "../lib/checkpointRewind.svelte";
  import { ProposedPlanController } from "../lib/proposedPlan.svelte";
  import { derivePendingCardRequests } from "../lib/requestCards";
  import {
    captureScrollAnchor,
    restoreScrollAnchor,
    shouldAutoLoadEarlier,
    shouldShowHistoryControl,
    type ScrollAnchorSnapshot,
  } from "../lib/threadHistory";
  import { expandable, itemText } from "../lib/transcript";
  import {
    activeRunId,
    cancelQueuedRun,
    editQueuedRun,
    interrupt,
    loadEarlierHistory,
    pendingRequests,
    promoteQueuedToSteer,
    providers,
    queuedMessages,
    rawThreadById,
    reorderQueuedRun,
    sendMessage,
    shellView,
    threadState,
    type ChatAttachment,
    type EnvironmentId,
    type ThreadId,
  } from "../lib/t3";
  import type { ProviderInteractionMode, RunId, RuntimeMode } from "@t3tools/contracts";
  import { connectionPhase, connectionRetryable, machines, nudgeEnvironmentIfDisconnected } from "../lib/machines";
  import { copy, isCopy } from "../lib/copy";
  import { presentAgentThread, resolveAgentThreadStatus, type AgentThreadStatus } from "../lib/threadStatus";
  import { localVisitedAt, recordThreadVisit } from "../lib/threadVisits.svelte";
  import {
    openThreadAccessPicker,
    openThreadModePicker,
    openThreadModelPicker,
    openThreadTraitsPicker,
    type ThreadControlTarget,
  } from "../lib/threadControls";

  import { Button, Icon, cn, watch } from "@context/ui";
  import Composer from "./Composer.svelte";
  import Item from "./Item.svelte";
  import QueuedMessages from "./QueuedMessages.svelte";
  import Requests from "./Requests.svelte";
  import Text from "./Text.svelte";
  import ThreadControlBar from "./ThreadControlBar.svelte";
  import ThreadTopbar from "./ThreadTopbar.svelte";

  const {
    environmentId,
    threadId,
    paneActive = true,
    showTopbar = true,
    onArchived,
  }: {
    environmentId: EnvironmentId;
    threadId: ThreadId;
    paneActive?: boolean | undefined;
    showTopbar?: boolean | undefined;
    onArchived?: (() => void) | undefined;
  } = $props();

  const detail = $derived(threadState(environmentId, threadId));
  const projection = $derived(Option.getOrUndefined(detail.data));
  /** Named in the header when the thread runs somewhere other than this app's own machine. */
  const remote = $derived(machines().find((machine) => machine.id === environmentId && machine.kind !== "local"));
  const shell = $derived(shellView(environmentId));
  const shellThread = $derived(rawThreadById(environmentId, threadId));
  const envPhase = $derived(connectionPhase(environmentId));
  const presentedShell = $derived.by(() => {
    if (!shellThread) return null;
    const subagentReq = shell.subagentPendingRequests.get(threadId) ?? null;
    return presentAgentThread(environmentId, shellThread, subagentReq, envPhase);
  });
  const threadStatus = $derived<AgentThreadStatus>(
    presentedShell ? resolveAgentThreadStatus(presentedShell, localVisitedAt(environmentId, threadId)) : "idle",
  );
  let windowFocused = $state(typeof document === "undefined" ? true : document.hasFocus());
  // invariant-ignore: no-unreasoned-effect -- subscribes to DOM window focus and visibility events
  $effect(() => {
    const sync = () => {
      windowFocused = document.visibilityState === "visible" && document.hasFocus();
    };
    window.addEventListener("focus", sync);
    window.addEventListener("blur", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.removeEventListener("focus", sync);
      window.removeEventListener("blur", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  });
  watch(
    () => (paneActive && windowFocused && connectionRetryable(envPhase) ? environmentId : null),
    (envId) => {
      if (envId) nudgeEnvironmentIfDisconnected(envId);
    },
  );
  let lastVisitViewKey: string | null = null;
  let lastVisitCompletedAt: string | null = null;
  // Advance visit watermark when the user is actively viewing this thread pane.
  watch(
    () => ({
      viewing: paneActive && windowFocused,
      envId: environmentId,
      tId: threadId,
      updatedAt: presentedShell?.updatedAt ?? null,
      completedAt: presentedShell?.latestRun?.completedAt ?? null,
      serverHasVisited: presentedShell ? presentedShell.lastVisitedAt !== undefined : false,
    }),
    (next) => {
      if (!next.viewing || !next.updatedAt) {
        lastVisitViewKey = null;
        return;
      }
      const viewKey = `${next.envId}/${next.tId}`;
      const visitedAt =
        next.completedAt && Date.parse(next.completedAt) > Date.parse(next.updatedAt)
          ? next.completedAt
          : next.updatedAt;
      const justOpened = viewKey !== lastVisitViewKey;
      const justCompleted = next.completedAt !== null && next.completedAt !== lastVisitCompletedAt;
      lastVisitViewKey = viewKey;
      lastVisitCompletedAt = next.completedAt;
      recordThreadVisit({
        environmentId: next.envId,
        threadId: next.tId,
        visitedAt,
        serverSupportsVisits: next.serverHasVisited,
        immediate: justOpened || justCompleted,
      });
    },
  );
  const archived = $derived(Boolean(shellThread?.archivedAt ?? projection?.thread.archivedAt));
  const project = $derived(shellThread ? shell.projects.find((p) => p.id === shellThread.projectId) : undefined);
  const workspaceRoot = $derived(
    shellThread?.worktreePath ?? projection?.thread.worktreePath ?? project?.workspaceRoot ?? null,
  );
  const allProviders = $derived(providers(environmentId));
  const threadModelSelection = $derived(shellThread?.modelSelection ?? projection?.thread.modelSelection ?? null);
  const threadRuntimeMode = $derived<RuntimeMode>(
    shellThread?.runtimeMode ?? projection?.thread.runtimeMode ?? "full-access",
  );
  const threadInteractionMode = $derived<ProviderInteractionMode>(
    shellThread?.interactionMode ?? projection?.thread.interactionMode ?? "default",
  );
  const activeProvider = $derived(
    threadModelSelection === null
      ? undefined
      : allProviders.find((p) => p.instanceId === threadModelSelection.instanceId),
  );
  const controlTarget = $derived<ThreadControlTarget | null>(
    threadModelSelection === null
      ? null
      : {
          environmentId,
          threadId,
          modelSelection: threadModelSelection,
          runtimeMode: threadRuntimeMode,
          interactionMode: threadInteractionMode,
          providers: allProviders,
        },
  );
  const title = $derived(shellThread?.title ?? projection?.thread.title);
  const items = $derived(projection?.visibleTurnItems ?? []);
  const ids = $derived(items.map((entry) => entry.sourceItemId as string));
  const runId = $derived(activeRunId(detail));
  const queued = $derived(queuedMessages(detail));
  const requests = $derived(pendingRequests(detail));
  const cardRequests = $derived(derivePendingCardRequests(items));
  const error = $derived(Option.getOrUndefined(detail.error));
  const cursor = $derived(paneActive ? nav.cursor("transcript") : null);
  const active = $derived(paneActive && nav.isActive("transcript"));
  /** Collapsible items the reader has opened, by item id. */
  const expanded = new SvelteSet<string>();
  const rewindCtrl = new CheckpointRewindController();
  const planCtrl = new ProposedPlanController();
  const worktreePath = $derived(shellThread?.worktreePath ?? projection?.thread.worktreePath ?? null);
  const supportsConversationRollback = $derived(
    providerSupportsRollback(allProviders, shellThread?.providerInstanceId ?? projection?.thread.providerInstanceId),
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
  const planActionContext = $derived(
    planCtrl.context({ environmentId, threadId, projection, runId, interactionMode: threadInteractionMode }),
  );

  watch(
    () => [environmentId, threadId, runId] as const,
    () => {
      rewindCtrl.reset();
      planCtrl.reset();
    },
  );

  let scroller: HTMLElement | undefined = $state();
  let contentEl: HTMLElement | undefined = $state();
  let pinned = true;
  let initialScrollDone = false;
  let lastScrollTop = 0;
  let programmaticScroll = false;
  let pendingScrollAnchor: ScrollAnchorSnapshot | null = null;
  let loadingEarlierRequest = $state(false);

  function pinToBottom(): void {
    if (!scroller || !pinned) return;
    programmaticScroll = true;
    scroller.scrollTop = scroller.scrollHeight;
    lastScrollTop = scroller.scrollTop;
    initialScrollDone = true;
    queueMicrotask(() => {
      programmaticScroll = false;
    });
  }

  const history = $derived(detail.history);
  const showHistoryBar = $derived(shouldShowHistoryControl(history));
  const historyLoading = $derived(history.loading || loadingEarlierRequest);

  function triggerLoadEarlier(): void {
    if (historyLoading || (!history.hasMoreHistory && history.error === null)) return;
    pinned = false;
    pendingScrollAnchor = scroller ? captureScrollAnchor(scroller, items[0]?.sourceItemId ?? null) : null;
    loadingEarlierRequest = true;
    void loadEarlierHistory(environmentId, threadId)
      .then((result) => {
        if (result._tag !== "loaded") pendingScrollAnchor = null;
      })
      .catch(() => {
        pendingScrollAnchor = null;
      })
      .finally(() => {
        loadingEarlierRequest = false;
      });
  }

  function onScroll() {
    if (!scroller) return;
    const nextTop = scroller.scrollTop;
    if (programmaticScroll) {
      lastScrollTop = nextTop;
      return;
    }
    const scrollingUp = nextTop < lastScrollTop;
    lastScrollTop = nextTop;
    pinned = scroller.scrollHeight - nextTop - scroller.clientHeight < 80;
    // Only auto-load earlier history when the user actively scrolls upward after the initial
    // scroll-to-bottom settles, preventing cold-boot scrollTop=0 or height-growth cascades.
    if (
      initialScrollDone &&
      scrollingUp &&
      !pinned &&
      shouldAutoLoadEarlier({
        scrollTop: nextTop,
        scrollHeight: scroller.scrollHeight,
        clientHeight: scroller.clientHeight,
        hasMoreHistory: history.hasMoreHistory,
        loading: historyLoading,
        hasError: history.error !== null,
        itemCount: items.length,
      })
    ) {
      triggerLoadEarlier();
    }
  }

  watch(
    () => [environmentId, threadId] as const,
    () => {
      pendingScrollAnchor = null;
      loadingEarlierRequest = false;
      pinned = true;
      initialScrollDone = false;
      lastScrollTop = 0;
    },
  );

  // Keep pinned transcripts anchored to the bottom when async turnItemDetail fetches, images,
  // or HtmlRenderItem iframes grow content height without changing the `items` array.
  watch(
    () => contentEl,
    (el) => {
      if (!el || typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver(() => {
        if (pinned && pendingScrollAnchor === null) pinToBottom();
      });
      observer.observe(el);
      return () => observer.disconnect();
    },
  );

  // Preserve reading position when older turns prepend, or follow new output when pinned to bottom.
  $effect.pre(() => {
    const firstId = items[0]?.sourceItemId ?? null;
    if (pendingScrollAnchor !== null && firstId !== null && firstId !== pendingScrollAnchor.anchorId) {
      const snapshot = pendingScrollAnchor;
      pendingScrollAnchor = null;
      void tick().then(() => {
        if (!scroller) return;
        programmaticScroll = true;
        restoreScrollAnchor(scroller, snapshot);
        lastScrollTop = scroller.scrollTop;
        queueMicrotask(() => {
          programmaticScroll = false;
        });
      });
      return;
    }
    if (items.length === 0 || !pinned) return;
    void tick().then(() => pinToBottom());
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

  // invariant-ignore: no-unreasoned-effect -- registers transcript keyboard region with external nav store
  $effect(() => {
    if (!paneActive) return;
    const stop = nav.register("transcript", {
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
        pickModel: () => {
          if (controlTarget && !archived) openThreadModelPicker(controlTarget);
        },
        pickTraits: () => {
          if (controlTarget && !archived) openThreadTraitsPicker(controlTarget);
        },
        pickAccess: () => {
          if (controlTarget && !archived) openThreadAccessPicker(controlTarget);
        },
        pickMode: () => {
          if (controlTarget && !archived) openThreadModePicker(controlTarget);
        },
      },
    });
    let cancelled = false;
    untrack(() => {
      nav.focus("transcript");
      nav.focusRootIfOutside(scroller?.parentElement ?? null);
    });
    // Also re-assert after DOM flush so overlays mounted later in the tree (e.g. Option+Tab MRU
    // switcher) have unmounted and no longer trip `hasBlockingModal()`.
    void tick().then(() => {
      if (!cancelled) nav.focusRootIfOutside(scroller?.parentElement ?? null);
    });
    return () => {
      cancelled = true;
      stop();
    };
  });

  function stopRun(run: RunId): void {
    nav.message = copy("agents.thread.stopping");
    interrupt(environmentId, threadId, run).catch((cause: unknown) => {
      const error = cause instanceof Error ? cause.message : String(cause);
      nav.message = copy("agents.thread.stop_failed", { error });
    });
  }

  // Ctrl+C stops the turn only while one is running.
  watch(
    () => (paneActive ? runId : null),
    (run) => {
      if (run === null) return;
      const unregister = nav.registerGlobal("stop", () => stopRun(run));
      return () => {
        unregister();
        if (isCopy(nav.message, "agents.thread.stopping")) nav.message = copy("agents.thread.stopped");
      };
    },
  );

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

  async function editQueued(queuedRunId: RunId, text: string): Promise<boolean> {
    try {
      await editQueuedRun(environmentId, threadId, queuedRunId, text);
      return true;
    } catch (cause: unknown) {
      const message = cause instanceof Error ? cause.message : String(cause);
      nav.message = copy("agents.thread.edit_queued_failed", { error: message });
      return false;
    }
  }

  async function reorderQueued(queuedRunId: RunId, beforeRunId: RunId | null): Promise<void> {
    try {
      await reorderQueuedRun(environmentId, threadId, queuedRunId, beforeRunId);
    } catch (cause: unknown) {
      const message = cause instanceof Error ? cause.message : String(cause);
      nav.message = copy("agents.thread.reorder_queued_failed", { error: message });
    }
  }
</script>

{#if showTopbar}
  <ThreadTopbar
    {environmentId}
    {threadId}
    {title}
    status={threadStatus}
    branch={shellThread?.branch}
    worktreePath={shellThread?.worktreePath}
    {remote}
    {archived}
    {onArchived}
  />
{/if}

<div
  class="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto"
  role="log"
  data-active={active || undefined}
  bind:this={scroller}
  onscroll={onScroll}
  onpointerdown={() => nav.focus("transcript")}
>
  <div bind:this={contentEl} class="mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-3 px-4 py-4 sm:px-6 sm:py-5">
    {#if (detail.status === "empty" || detail.status === "synchronizing") && !error}
      {#if items.length === 0}<p class="text-muted-foreground"><Text text={copy("agents.loading")} /></p>{/if}
    {/if}
    {#if detail.status === "deleted"}
      <p class="text-muted-foreground"><Text text={copy("agents.thread.deleted")} /></p>
    {/if}
    {#if error}<p class="text-destructive">{error}</p>{/if}
    {#if showHistoryBar}
      <div class="history-bar flex flex-col items-center gap-1.5 pb-1" data-history-pagination>
        {#if history.hasMoreHistory || historyLoading}
          <Button
            size="sm"
            variant="outline"
            tabindex={-1}
            disabled={historyLoading}
            data-action="load-earlier"
            onclick={triggerLoadEarlier}
          >
            {#if historyLoading}
              <Icon name="loader" class="size-3 animate-spin motion-reduce:animate-none" />
              <Text text={copy("agents.thread.loading_earlier")} />
            {:else}
              <Icon name="chevron-up" class="size-3" />
              <Text text={copy("agents.thread.load_earlier")} />
            {/if}
          </Button>
        {/if}
        {#if history.error}
          <div class="flex items-center gap-2 text-2xs text-destructive" role="alert">
            <span>{history.error}</span>
            {#if !historyLoading}
              <Button size="sm" variant="ghost" tabindex={-1} onclick={triggerLoadEarlier}>
                <Text text={copy("agents.thread.retry_earlier")} />
              </Button>
            {/if}
          </div>
        {/if}
      </div>
    {/if}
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
          planAction={entry.item.type === "proposed_plan" ? planActionContext : undefined}
        />
      </div>
    {/each}
  </div>
</div>

<Requests {environmentId} {threadId} {requests} {cardRequests} {paneActive} />
<QueuedMessages
  {queued}
  {runId}
  onSteer={steerQueued}
  onEdit={editQueued}
  onReorder={reorderQueued}
  onCancel={cancelQueued}
/>
{#if controlTarget}
  <ThreadControlBar target={controlTarget} disabled={archived} />
{/if}
<Composer
  {environmentId}
  {workspaceRoot}
  provider={activeProvider}
  draftKey={threadId}
  {paneActive}
  placeholder={copy(runId === null ? "agents.composer.message" : "agents.composer.running")}
  sendLabel={runId === null ? undefined : copy("agents.composer.queue_action")}
  sendKind={runId === null ? "send" : "queue"}
  onSend={(text: string, attachments: readonly ChatAttachment[]) =>
    sendMessage(environmentId, threadId, { text, mode: runId === null ? "start" : "queue", attachments })}
  onStop={runId === null ? undefined : () => stopRun(runId)}
  alternate={runId === null
    ? undefined
    : {
        label: copy("agents.composer.steer"),
        kind: "steer",
        onSend: (text: string, attachments: readonly ChatAttachment[]) =>
          sendMessage(environmentId, threadId, { text, mode: "steer", attachments }),
      }}
/>

<style>
  .history-bar {
    overflow-anchor: none;
  }
</style>
