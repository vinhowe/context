<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { Button, Icon } from "@context/ui";
  import { CANVAS_Z } from "#lib/canvas-layers";
  import {
    authorHueColor,
    authorInitials,
    type CommentFilterMode,
    type CommentThreadView,
    filterCommentThreads,
    formatRelativeTime,
    stopCanvasBubble,
  } from "#lib/comments";

  interface Props {
    open: boolean;
    threads: readonly CommentThreadView[];
    activeThreadId: string | null;
    filter: CommentFilterMode;
    commentsVisible: boolean;
    readOnly: boolean;
    onFilterChange: (filter: CommentFilterMode) => void;
    onSelectThread: (nodeId: string) => void;
    onSetResolved: (nodeId: string, resolved: boolean) => void;
    onToggleVisibility: () => void;
    onEnterCommentTool: () => void;
    onClose: () => void;
  }

  const {
    open,
    threads,
    activeThreadId,
    filter,
    commentsVisible,
    readOnly,
    onFilterChange,
    onSelectThread,
    onSetResolved,
    onToggleVisibility,
    onEnterCommentTool,
    onClose,
  }: Props = $props();

  const copyStore = getCopyStore();
  const justNowLabel = $derived(copyText(copyStore, "comments.just_now").text);
  const searchPlaceholder = $derived(copyText(copyStore, "comments.search_placeholder").text);
  const togglePinsLabel = $derived(
    copyText(copyStore, commentsVisible ? "comments.hide_pins" : "comments.show_pins").text,
  );

  let query = $state("");

  const openCount = $derived(threads.filter((t) => !t.resolved).length);
  const resolvedCount = $derived(threads.filter((t) => t.resolved).length);
  const filteredThreads = $derived(filterCommentThreads(threads, filter, query));

  function handleWindowKeyDown(e: KeyboardEvent): void {
    if (!open || e.key !== "Escape") return;
    const target = e.target as HTMLElement | null;
    if (target?.tagName === "TEXTAREA" || target?.tagName === "INPUT") return;
    e.stopPropagation();
    e.preventDefault();
    onClose();
  }
</script>

<svelte:window onkeydown={handleWindowKeyDown} />

{#if open}
  <aside
    aria-label={copyText(copyStore, "comments.title").text}
    data-comments-drawer
    data-pod-plane
    use:stopCanvasBubble
    class="surface-pod pointer-events-auto absolute top-[max(4.25rem,calc(env(safe-area-inset-top)+3.5rem))] right-[max(0.75rem,env(safe-area-inset-right))] bottom-[max(4.5rem,calc(env(safe-area-inset-bottom)+3.75rem))] flex w-[min(336px,calc(100vw-24px))] flex-col overflow-hidden rounded-[var(--radius-pod)] text-popover-foreground md:right-[max(1rem,env(safe-area-inset-right))]"
    style:z-index={CANVAS_Z.commentsDrawer}
  >
    <div class="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2.5">
      <div class="flex items-center gap-2">
        <h2 class="text-xs font-semibold text-foreground"><Copy id="comments.title" /></h2>
        {#if openCount > 0}
          <span class="rounded-full bg-secondary px-1.5 py-0.5 text-2xs font-medium tabular-nums text-muted-foreground">
            {openCount}
          </span>
        {/if}
      </div>

      <div class="flex items-center gap-0.5">
        <Button variant="ghost" size="icon-xs" aria-label={togglePinsLabel} onclick={onToggleVisibility}>
          <Icon name={commentsVisible ? "eye" : "eye-off"} class="size-3.5" />
        </Button>
        {#if !readOnly}
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={copyText(copyStore, "action.tool_comment").text}
            onclick={onEnterCommentTool}
          >
            <Icon name="plus" class="size-3.5" />
          </Button>
        {/if}
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={copyText(copyStore, "comments.cancel").text}
          onclick={onClose}
        >
          <Icon name="x" class="size-3.5" />
        </Button>
      </div>
    </div>

    <div class="flex flex-col gap-2 border-b border-border/60 px-3 py-2">
      <div class="grid grid-cols-3 gap-1 rounded-lg bg-secondary/70 p-0.5" role="tablist">
        {#each [{ id: "open", copyId: "comments.filter_open", count: openCount }, { id: "resolved", copyId: "comments.filter_resolved", count: resolvedCount }, { id: "all", copyId: "comments.filter_all", count: threads.length }] as tab (tab.id)}
          <button
            type="button"
            role="tab"
            aria-selected={filter === tab.id}
            data-comments-filter={tab.id}
            class="flex h-6 items-center justify-center gap-1 rounded-md px-2 text-2xs font-medium transition-colors {filter ===
            tab.id
              ? 'bg-background text-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground'}"
            onclick={() => onFilterChange(tab.id as CommentFilterMode)}
          >
            <Copy id={tab.copyId} />
            <span class="tabular-nums opacity-70">{tab.count}</span>
          </button>
        {/each}
      </div>

      <div class="relative">
        <Icon
          name="search"
          class="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <input
          type="text"
          bind:value={query}
          data-comments-search
          placeholder={searchPlaceholder}
          class="h-7 w-full rounded-lg border border-border/70 bg-background/80 pr-2.5 pl-8 text-xs text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none"
          onkeydown={(e) => e.stopPropagation()}
        />
      </div>

      {#if !commentsVisible}
        <div
          class="flex items-center justify-between gap-2 rounded-lg bg-secondary/80 px-2.5 py-1.5 text-2xs text-muted-foreground"
        >
          <span><Copy id="comments.hidden_notice" /></span>
          <button
            type="button"
            class="font-medium text-foreground underline-offset-2 hover:underline"
            onclick={onToggleVisibility}
          >
            <Copy id="comments.show_pins" />
          </button>
        </div>
      {/if}
    </div>

    <div class="flex-1 overflow-y-auto divide-y divide-border/50">
      {#if filteredThreads.length === 0}
        <div class="flex flex-col items-center justify-center px-5 py-10 text-center">
          <div class="flex size-9 items-center justify-center rounded-full bg-secondary text-muted-foreground">
            <Icon name="message-square" class="size-4" />
          </div>
          <p class="mt-2.5 text-xs font-medium text-foreground">
            {#if filter === "open"}
              <Copy id="comments.empty_open" />
            {:else if filter === "resolved"}
              <Copy id="comments.empty_resolved" />
            {:else}
              <Copy id="comments.empty_all" />
            {/if}
          </p>
          {#if !readOnly && filter !== "resolved"}
            <p class="mt-1 text-2xs leading-relaxed text-muted-foreground">
              <Copy id="comments.empty_hint" />
            </p>
          {/if}
        </div>
      {:else}
        {#each filteredThreads as thread (thread.node_id)}
          {@const root = thread.messages[0]}
          {@const selected = activeThreadId === thread.node_id}
          <div
            data-comments-drawer-item={thread.node_id}
            class="group relative flex items-start gap-2.5 px-3 py-2.5 transition-colors hover:bg-secondary/50 {selected
              ? 'bg-secondary/80'
              : ''}"
          >
            <button
              type="button"
              class="flex min-w-0 flex-1 items-start gap-2.5 text-left"
              onclick={() => onSelectThread(thread.node_id)}
            >
              <span
                class="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full text-3xs font-semibold text-white"
                style:background={authorHueColor(root?.author_hue ?? 210)}
              >
                {#if thread.resolved}
                  <Icon name="check" class="size-3" />
                {:else}
                  {authorInitials(root?.author_name ?? "Comment")}
                {/if}
              </span>

              <div class="min-w-0 flex-1">
                <div class="flex items-center justify-between gap-2">
                  <span class="truncate text-xs font-semibold text-foreground">
                    {root?.author_name ?? "Comment"}
                  </span>
                  <span class="shrink-0 text-2xs text-muted-foreground">
                    {formatRelativeTime(thread.updated_at_ms, Date.now(), justNowLabel)}
                  </span>
                </div>
                {#if root?.body}
                  <p class="mt-0.5 line-clamp-2 text-xs leading-snug text-muted-foreground">{root.body}</p>
                {/if}
                <div class="mt-1.5 flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
                  {#if thread.reply_count > 0}
                    <span class="rounded-full bg-secondary px-1.5 py-0.5 font-medium">
                      {#if thread.reply_count === 1}
                        <Copy id="comments.replies_one" />
                      {:else}
                        <Copy id="comments.replies_many" params={{ count: thread.reply_count }} />
                      {/if}
                    </span>
                  {/if}
                  {#if thread.anchor.kind === "node"}
                    <span class="inline-flex items-center gap-0.5 rounded-full bg-secondary px-1.5 py-0.5">
                      <Icon name="pin" class="size-2.5" />
                      <Copy id="comments.anchored_to_node" />
                    </span>
                  {/if}
                  {#if thread.resolved}
                    <span class="inline-flex items-center gap-0.5 rounded-full bg-secondary px-1.5 py-0.5">
                      <Icon name="check-circle" class="size-2.5" />
                      <Copy id="comments.resolved_badge" />
                    </span>
                  {/if}
                </div>
              </div>
            </button>

            {#if !readOnly}
              <Button
                variant="ghost"
                size="icon-xs"
                class="shrink-0 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                aria-label={copyText(copyStore, thread.resolved ? "comments.reopen" : "comments.resolve").text}
                onclick={(e: MouseEvent) => {
                  e.stopPropagation();
                  onSetResolved(thread.node_id, !thread.resolved);
                }}
              >
                <Icon name={thread.resolved ? "rotate-ccw" : "check-circle"} class="size-3.5" />
              </Button>
            {/if}
          </div>
        {/each}
      {/if}
    </div>
  </aside>
{/if}
