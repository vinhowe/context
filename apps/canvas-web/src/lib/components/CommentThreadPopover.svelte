<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { Button, Icon } from "@context/ui";
  import { CANVAS_Z } from "#lib/canvas-layers";
  import {
    authorHueColor,
    authorInitials,
    type CommentThreadView,
    computeCommentPopoverPosition,
    type DraftCommentPin,
    formatRelativeTime,
    QUICK_REACTION_EMOJIS,
    stopCanvasBubble,
  } from "#lib/comments";

  interface Props {
    thread: CommentThreadView | null;
    draftPin: DraftCommentPin | null;
    viewport: { width: number; height: number };
    readOnly: boolean;
    canNavigate: boolean;
    onCreateComment: (body: string) => void;
    onReply: (nodeId: string, body: string) => void;
    onEditMessage: (nodeId: string, messageId: string, body: string) => void;
    onDeleteMessage: (nodeId: string, messageId: string) => void;
    onDeleteThread: (nodeId: string) => void;
    onToggleReaction: (nodeId: string, messageId: string, emoji: string) => void;
    onSetResolved: (nodeId: string, resolved: boolean) => void;
    onNavigate: (direction: -1 | 1) => void;
    onClose: () => void;
  }

  const {
    thread,
    draftPin,
    viewport,
    readOnly,
    canNavigate,
    onCreateComment,
    onReply,
    onEditMessage,
    onDeleteMessage,
    onDeleteThread,
    onToggleReaction,
    onSetResolved,
    onNavigate,
    onClose,
  }: Props = $props();

  const copyStore = getCopyStore();
  const justNowLabel = $derived(copyText(copyStore, "comments.just_now").text);
  const addPlaceholder = $derived(copyText(copyStore, "comments.add_placeholder").text);
  const replyPlaceholder = $derived(copyText(copyStore, "comments.reply_placeholder").text);
  const prevLabel = $derived(copyText(copyStore, "comments.prev_thread").text);
  const nextLabel = $derived(copyText(copyStore, "comments.next_thread").text);
  const resolveLabel = $derived(copyText(copyStore, "comments.resolve").text);
  const reopenLabel = $derived(copyText(copyStore, "comments.reopen").text);
  const deleteThreadLabel = $derived(copyText(copyStore, "comments.delete_thread").text);
  const addReactionLabel = $derived(copyText(copyStore, "comments.add_reaction").text);

  let composerText = $state("");
  let editingMessageId = $state<string | null>(null);
  let editDraft = $state("");
  let reactionPickerMessageId = $state<string | null>(null);
  let composerEl = $state<HTMLTextAreaElement | undefined>(undefined);
  let listEl = $state<HTMLDivElement | undefined>(undefined);

  const anchorPoint = $derived(
    draftPin
      ? { x: draftPin.screenX, y: draftPin.screenY }
      : thread
        ? { x: thread.screen_x, y: thread.screen_y }
        : null,
  );

  const popoverPos = $derived.by(() => {
    if (!anchorPoint) return null;
    const estHeight = draftPin ? 148 : Math.min(420, 148 + (thread?.messages.length ?? 1) * 76);
    return computeCommentPopoverPosition(anchorPoint, viewport, { width: 324, height: estHeight });
  });

  // invariant-ignore: no-unreasoned-effect -- focus composer cleanly when opening a new draft pin or switching thread
  $effect(() => {
    const key = draftPin ? `draft:${draftPin.id}` : (thread?.node_id ?? null);
    if (!key) return;
    composerText = "";
    editingMessageId = null;
    reactionPickerMessageId = null;
    if (draftPin && composerEl) {
      queueMicrotask(() => composerEl?.focus());
    }
  });

  // invariant-ignore: no-unreasoned-effect -- scroll thread transcript to newest reply
  $effect(() => {
    const count = thread?.messages.length ?? 0;
    if (count > 1 && listEl) {
      queueMicrotask(() => {
        if (listEl) listEl.scrollTop = listEl.scrollHeight;
      });
    }
  });

  function submitComposer(): void {
    const trimmed = composerText.trim();
    if (!trimmed || readOnly) return;
    if (draftPin) {
      onCreateComment(trimmed);
      composerText = "";
    } else if (thread) {
      onReply(thread.node_id, trimmed);
      composerText = "";
    }
  }

  function handleComposerKeyDown(e: KeyboardEvent): void {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submitComposer();
    }
  }

  function startEdit(messageId: string, body: string): void {
    editingMessageId = messageId;
    editDraft = body;
    reactionPickerMessageId = null;
  }

  function commitEdit(): void {
    if (!thread || !editingMessageId) return;
    const trimmed = editDraft.trim();
    if (trimmed) {
      onEditMessage(thread.node_id, editingMessageId, trimmed);
    }
    editingMessageId = null;
  }

  function handleEditKeyDown(e: KeyboardEvent): void {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      editingMessageId = null;
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      commitEdit();
    }
  }

  function handleWindowKeyDown(e: KeyboardEvent): void {
    if (!popoverPos || !(draftPin ?? thread)) return;
    const target = e.target as HTMLElement | null;
    if (target?.tagName === "TEXTAREA" || target?.tagName === "INPUT" || target?.isContentEditable) return;
    if (e.key === "Escape") {
      e.stopPropagation();
      e.preventDefault();
      onClose();
    } else if (canNavigate && !draftPin && (e.key === "]" || e.key === "n")) {
      e.stopPropagation();
      e.preventDefault();
      onNavigate(1);
    } else if (canNavigate && !draftPin && (e.key === "[" || e.key === "p")) {
      e.stopPropagation();
      e.preventDefault();
      onNavigate(-1);
    }
  }
</script>

<svelte:window onkeydown={handleWindowKeyDown} />

{#if popoverPos && (draftPin ?? thread)}
  <div
    role="region"
    aria-label={copyText(copyStore, "comments.title").text}
    data-comment-popover
    data-pod-plane
    use:stopCanvasBubble
    class="surface-pod pointer-events-auto absolute flex w-[min(324px,calc(100vw-24px))] flex-col overflow-hidden rounded-[var(--radius-pod)] text-popover-foreground"
    style:left="{popoverPos.left}px"
    style:top="{popoverPos.top}px"
    style:z-index={CANVAS_Z.commentPopover}
  >
    {#if draftPin}
      <div class="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
        <div class="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
          <Icon name="message-square" class="size-3.5 text-muted-foreground" />
          <span><Copy id="action.tool_comment" /></span>
          {#if draftPin.anchoredNodeId}
            <span class="rounded-full bg-secondary px-1.5 py-0.5 text-3xs font-medium text-muted-foreground">
              <Copy id="comments.anchored_to_node" />
            </span>
          {/if}
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={copyText(copyStore, "comments.cancel").text}
          onclick={onClose}
        >
          <Icon name="x" class="size-3.5" />
        </Button>
      </div>

      <div class="p-3">
        <textarea
          bind:this={composerEl}
          bind:value={composerText}
          data-comment-composer
          rows={2}
          placeholder={addPlaceholder}
          class="w-full resize-none rounded-lg border border-border/70 bg-background/80 px-2.5 py-2 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none"
          onkeydown={handleComposerKeyDown}></textarea>
        <div class="mt-2 flex items-center justify-end gap-1.5">
          <Button variant="ghost" size="xs" onclick={onClose}>
            <Copy id="comments.cancel" />
          </Button>
          <Button
            variant="default"
            size="xs"
            data-comment-submit
            disabled={!composerText.trim()}
            onclick={submitComposer}
          >
            <Copy id="comments.post" />
          </Button>
        </div>
      </div>
    {:else if thread}
      <div class="flex items-center justify-between gap-1 border-b border-border/60 px-2.5 py-1.5">
        <div class="flex min-w-0 items-center gap-1">
          {#if canNavigate}
            <Button variant="ghost" size="icon-xs" aria-label={prevLabel} onclick={() => onNavigate(-1)}>
              <Icon name="chevron-left" class="size-3.5" />
            </Button>
            <Button variant="ghost" size="icon-xs" aria-label={nextLabel} onclick={() => onNavigate(1)}>
              <Icon name="chevron-right" class="size-3.5" />
            </Button>
          {/if}
          {#if thread.resolved}
            <span
              class="inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-2xs font-medium text-muted-foreground"
            >
              <Icon name="check-circle" class="size-3" />
              <Copy id="comments.resolved_badge" />
            </span>
          {:else if thread.anchor.kind === "node"}
            <span
              class="inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-2xs font-medium text-muted-foreground"
            >
              <Icon name="pin" class="size-3" />
              <Copy id="comments.anchored_to_node" />
            </span>
          {/if}
        </div>

        <div class="flex items-center gap-0.5">
          {#if !readOnly}
            <Button
              variant="ghost"
              size="icon-xs"
              data-comment-resolve
              aria-label={thread.resolved ? reopenLabel : resolveLabel}
              onclick={() => onSetResolved(thread.node_id, !thread.resolved)}
            >
              <Icon name={thread.resolved ? "rotate-ccw" : "check-circle"} class="size-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              data-comment-delete-thread
              aria-label={deleteThreadLabel}
              onclick={() => onDeleteThread(thread.node_id)}
            >
              <Icon name="trash" class="size-3.5" />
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

      <div bind:this={listEl} class="max-h-[min(320px,46vh)] divide-y divide-border/50 overflow-y-auto">
        {#each thread.messages as msg (msg.id)}
          <div data-comment-message={msg.id} class="group px-3 py-2.5">
            <div class="flex items-start gap-2">
              <span
                class="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full text-3xs font-semibold text-white"
                style:background={authorHueColor(msg.author_hue)}
              >
                {authorInitials(msg.author_name)}
              </span>

              <div class="min-w-0 flex-1">
                <div class="flex items-center justify-between gap-2">
                  <div class="flex min-w-0 items-baseline gap-1.5">
                    <span class="truncate text-xs font-semibold text-foreground">{msg.author_name}</span>
                    <span class="shrink-0 text-2xs text-muted-foreground">
                      {formatRelativeTime(msg.created_at_ms, Date.now(), justNowLabel)}
                    </span>
                    {#if msg.edited_at_ms !== null}
                      <span class="shrink-0 text-3xs text-muted-foreground">
                        <Copy id="comments.edited_badge" />
                      </span>
                    {/if}
                  </div>

                  {#if !readOnly && editingMessageId !== msg.id}
                    <div
                      class="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100"
                    >
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={addReactionLabel}
                        onclick={() => (reactionPickerMessageId = reactionPickerMessageId === msg.id ? null : msg.id)}
                      >
                        <Icon name="plus" class="size-3" />
                      </Button>
                      {#if msg.is_mine}
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={copyText(copyStore, "comments.edit").text}
                          onclick={() => startEdit(msg.id, msg.body)}
                        >
                          <Icon name="pencil" class="size-3" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={copyText(copyStore, "comments.delete").text}
                          onclick={() => onDeleteMessage(thread.node_id, msg.id)}
                        >
                          <Icon name="trash" class="size-3" />
                        </Button>
                      {/if}
                    </div>
                  {/if}
                </div>

                {#if editingMessageId === msg.id}
                  <div class="mt-1.5">
                    <textarea
                      bind:value={editDraft}
                      rows={2}
                      class="w-full resize-none rounded-lg border border-border/70 bg-background px-2 py-1.5 text-xs leading-relaxed text-foreground focus:border-ring focus:outline-none"
                      onkeydown={handleEditKeyDown}></textarea>
                    <div class="mt-1.5 flex justify-end gap-1">
                      <Button variant="ghost" size="xs" onclick={() => (editingMessageId = null)}>
                        <Copy id="comments.cancel" />
                      </Button>
                      <Button variant="default" size="xs" disabled={!editDraft.trim()} onclick={commitEdit}>
                        <Copy id="comments.save" />
                      </Button>
                    </div>
                  </div>
                {:else}
                  <p class="mt-0.5 whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground/95">
                    {msg.body}
                  </p>
                {/if}

                {#if msg.reactions.length > 0 || reactionPickerMessageId === msg.id}
                  <div class="mt-1.5 flex flex-wrap items-center gap-1">
                    {#each msg.reactions as rx (rx.emoji)}
                      <button
                        type="button"
                        data-comment-reaction={rx.emoji}
                        disabled={readOnly}
                        class="inline-flex h-6 items-center gap-1 rounded-full border px-2 text-2xs font-medium transition-colors {rx.reacted_by_me
                          ? 'border-foreground/40 bg-secondary text-foreground'
                          : 'border-border/70 bg-background/60 text-muted-foreground hover:border-foreground/30 hover:text-foreground'}"
                        onclick={() => onToggleReaction(thread.node_id, msg.id, rx.emoji)}
                      >
                        <span>{rx.emoji}</span>
                        <span class="tabular-nums">{rx.count}</span>
                      </button>
                    {/each}
                  </div>
                {/if}

                {#if reactionPickerMessageId === msg.id && !readOnly}
                  <div
                    data-comment-reaction-picker
                    class="mt-1.5 inline-flex items-center gap-0.5 rounded-full border border-border/70 bg-background/90 p-0.5 shadow-sm"
                  >
                    {#each QUICK_REACTION_EMOJIS as emoji (emoji)}
                      <button
                        type="button"
                        class="flex size-6 items-center justify-center rounded-full text-xs transition-transform hover:scale-110 hover:bg-secondary"
                        onclick={() => {
                          onToggleReaction(thread.node_id, msg.id, emoji);
                          reactionPickerMessageId = null;
                        }}
                      >
                        {emoji}
                      </button>
                    {/each}
                  </div>
                {/if}
              </div>
            </div>
          </div>
        {/each}
      </div>

      {#if !readOnly}
        <div class="border-t border-border/60 p-2.5">
          <div
            class="flex items-end gap-1.5 rounded-lg border border-border/70 bg-background/80 p-1.5 focus-within:border-ring"
          >
            <textarea
              bind:this={composerEl}
              bind:value={composerText}
              data-comment-reply-input
              rows={1}
              placeholder={replyPlaceholder}
              class="max-h-24 min-h-6 flex-1 resize-none bg-transparent px-1 py-0.5 text-xs leading-snug text-foreground placeholder:text-muted-foreground focus:outline-none"
              onkeydown={handleComposerKeyDown}></textarea>
            <Button
              variant="default"
              size="icon-xs"
              data-comment-reply-submit
              aria-label={copyText(copyStore, "comments.reply").text}
              disabled={!composerText.trim()}
              onclick={submitComposer}
            >
              <Icon name="send" class="size-3" />
            </Button>
          </div>
        </div>
      {:else}
        <div class="border-t border-border/60 px-3 py-2 text-2xs text-muted-foreground">
          <Copy id="comments.view_only_hint" />
        </div>
      {/if}
    {/if}
  </div>
{/if}
