<script lang="ts">
  import type { RunId } from "@t3tools/contracts";
  import { Button, Icon, Kbd, Tooltip, cn, watch } from "@context/ui";

  import { nav, type EditorControls } from "../keys/nav.svelte";
  import { copy, plain } from "../lib/copy";
  import { canMoveQueued, computeMoveDelta, computeReorderTarget, resolveQueuedEditText } from "../lib/queuedMessages";
  import type { QueuedMessage } from "../lib/t3";
  import Editor from "./Editor.svelte";
  import Text from "./Text.svelte";

  const {
    queued,
    runId,
    onSteer,
    onEdit,
    onReorder,
    onCancel,
  }: {
    queued: readonly QueuedMessage[];
    runId: RunId | null;
    onSteer: (queuedRunId: RunId) => void;
    onEdit: (queuedRunId: RunId, text: string) => Promise<boolean>;
    onReorder: (queuedRunId: RunId, beforeRunId: RunId | null) => Promise<void>;
    onCancel: (queuedRunId: RunId) => void;
  } = $props();

  let editingRunId = $state<RunId | null>(null);
  let savingRunId = $state<RunId | null>(null);
  let busyReorderId = $state<RunId | null>(null);
  let draggingRunId = $state<RunId | null>(null);
  let dragOverRunId = $state<RunId | null>(null);
  let editControls: EditorControls | undefined;

  watch(
    () => queued,
    (items) => {
      if (editingRunId !== null && !items.some((entry) => entry.runId === editingRunId)) {
        editingRunId = null;
        editControls = undefined;
      }
    },
  );

  function beginEdit(item: QueuedMessage): void {
    if (item.editable === false || savingRunId !== null) return;
    editingRunId = item.runId;
  }

  function cancelEdit(): void {
    editingRunId = null;
    editControls = undefined;
    nav.leaveEditor();
  }

  async function commitEdit(item: QueuedMessage, draft: string): Promise<boolean> {
    if (savingRunId !== null) return false;
    const resolution = resolveQueuedEditText(draft, item.text);
    if (resolution.kind === "empty") return false;
    if (resolution.kind === "unchanged") {
      cancelEdit();
      return true;
    }
    savingRunId = item.runId;
    try {
      const ok = await onEdit(item.runId, resolution.text);
      if (ok) cancelEdit();
      return ok;
    } finally {
      savingRunId = null;
    }
  }

  async function moveDelta(targetRunId: RunId, delta: -1 | 1): Promise<void> {
    if (busyReorderId !== null || editingRunId !== null) return;
    const instruction = computeMoveDelta(queued, targetRunId, delta);
    if (!instruction) return;
    busyReorderId = targetRunId;
    try {
      await onReorder(instruction.runId, instruction.beforeRunId);
    } finally {
      busyReorderId = null;
    }
  }

  function onDragStart(event: DragEvent, itemRunId: RunId): void {
    if (editingRunId !== null || busyReorderId !== null || queued.length <= 1) {
      event.preventDefault();
      return;
    }
    draggingRunId = itemRunId;
    event.dataTransfer?.setData("text/plain", itemRunId);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
  }

  function onDragOver(event: DragEvent, targetRunId: RunId): void {
    if (draggingRunId === null || draggingRunId === targetRunId) return;
    event.preventDefault();
    dragOverRunId = targetRunId;
  }

  async function onDrop(event: DragEvent, targetIndex: number): Promise<void> {
    event.preventDefault();
    const sourceId = draggingRunId;
    draggingRunId = null;
    dragOverRunId = null;
    if (sourceId === null || busyReorderId !== null) return;
    const fromIndex = queued.findIndex((entry) => entry.runId === sourceId);
    const instruction = computeReorderTarget(queued, fromIndex, targetIndex);
    if (!instruction) return;
    busyReorderId = instruction.runId;
    try {
      await onReorder(instruction.runId, instruction.beforeRunId);
    } finally {
      busyReorderId = null;
    }
  }

  function onDragEnd(): void {
    draggingRunId = null;
    dragOverRunId = null;
  }
</script>

{#if queued.length > 0}
  <div class="mx-auto flex w-full max-w-3xl flex-col px-6 pb-2" data-queued-messages>
    <section class="overflow-hidden rounded-panel border bg-muted/30">
      <div
        class="flex h-7 items-center gap-1.5 border-b px-3 text-3xs font-medium tracking-wider text-muted-foreground uppercase"
      >
        <Icon name="list-ordered" class="size-3.5" />
        <Text text={copy("agents.thread.queued_header", { count: queued.length })} />
      </div>
      <div role="list" class="divide-y">
        {#each queued as item, index (item.runId)}
          {@const isEditing = editingRunId === item.runId}
          {@const rowBusy = savingRunId === item.runId || busyReorderId === item.runId}
          {@const canReorder = queued.length > 1 && editingRunId === null && busyReorderId === null}
          <div
            role="listitem"
            draggable={canReorder}
            data-queued-item={item.runId}
            data-editing={isEditing || undefined}
            ondragstart={(event) => onDragStart(event, item.runId)}
            ondragover={(event) => onDragOver(event, item.runId)}
            ondrop={(event) => void onDrop(event, index)}
            ondragend={onDragEnd}
            class={cn(
              "flex flex-col gap-1.5 px-3 py-1.5 transition-colors",
              dragOverRunId === item.runId && "bg-muted/60 ring-1 ring-ring/50 ring-inset",
              draggingRunId === item.runId && "opacity-60",
            )}
          >
            {#if isEditing}
              <Editor
                initial={item.text}
                placeholder={copy("agents.thread.edit_queued_placeholder")}
                onready={(controls: EditorControls) => {
                  editControls = controls;
                  controls.enter();
                }}
                onSubmit={(text: string) => commitEdit(item, text)}
                onLeave={cancelEdit}
              />
              <div class="flex items-center justify-end gap-1.5">
                <Button
                  variant="ghost"
                  size="xs"
                  tabindex={-1}
                  data-action="cancel-edit-queued"
                  disabled={savingRunId === item.runId}
                  onclick={cancelEdit}
                >
                  <Text text={copy("agents.thread.cancel_queued")} />
                  <Kbd>Esc</Kbd>
                </Button>
                <Button
                  size="xs"
                  tabindex={-1}
                  data-action="save-edit-queued"
                  disabled={savingRunId === item.runId}
                  onclick={() => editControls?.submitNow(false)}
                >
                  <Icon name="check" />
                  <Text text={copy("agents.thread.save_queued")} />
                  <Kbd>Cmd+Enter</Kbd>
                </Button>
              </div>
            {:else}
              <div class="flex items-center gap-1.5">
                {#if queued.length > 1}
                  <span class="flex shrink-0 cursor-grab items-center text-muted-foreground/70" aria-hidden="true">
                    <Icon name="grip-horizontal" class="size-3.5" />
                  </span>
                {/if}
                <span class="min-w-0 flex-1 truncate text-xs">{item.text}</span>
                {#if queued.length > 1}
                  <Tooltip label={plain(copy("agents.thread.move_queued_up"))} side="top">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      tabindex={-1}
                      data-action="move-queued-up"
                      aria-label={plain(copy("agents.thread.move_queued_up"))}
                      disabled={!canReorder || !canMoveQueued(queued.length, index, "up")}
                      onclick={() => void moveDelta(item.runId, -1)}
                    >
                      <Icon name="chevron-up" class="size-3.5" />
                    </Button>
                  </Tooltip>
                  <Tooltip label={plain(copy("agents.thread.move_queued_down"))} side="top">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      tabindex={-1}
                      data-action="move-queued-down"
                      aria-label={plain(copy("agents.thread.move_queued_down"))}
                      disabled={!canReorder || !canMoveQueued(queued.length, index, "down")}
                      onclick={() => void moveDelta(item.runId, 1)}
                    >
                      <Icon name="chevron-down" class="size-3.5" />
                    </Button>
                  </Tooltip>
                {/if}
                {#if item.editable !== false}
                  <Tooltip label={plain(copy("agents.thread.edit_queued_label"))} side="top">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      tabindex={-1}
                      data-action="edit-queued"
                      aria-label={plain(copy("agents.thread.edit_queued_label"))}
                      disabled={rowBusy || editingRunId !== null}
                      onclick={() => beginEdit(item)}
                    >
                      <Icon name="pencil" class="size-3.5" />
                    </Button>
                  </Tooltip>
                {/if}
                {#if runId !== null}
                  <Button
                    variant="secondary"
                    size="xs"
                    tabindex={-1}
                    data-action="steer-queued"
                    disabled={rowBusy}
                    onclick={() => onSteer(item.runId)}
                  >
                    <Icon name="corner-up-right" /><Text text={copy("agents.thread.steer_now")} />
                  </Button>
                {/if}
                <Tooltip label={plain(copy("agents.thread.cancel_queued"))} side="top" align="end">
                  <Button
                    variant="ghost"
                    size="xs"
                    tabindex={-1}
                    data-action="cancel-queued"
                    disabled={rowBusy}
                    onclick={() => onCancel(item.runId)}
                  >
                    <Icon name="x" /><Text text={copy("agents.thread.cancel_queued")} />
                  </Button>
                </Tooltip>
              </div>
            {/if}
          </div>
        {/each}
      </div>
    </section>
  </div>
{/if}
