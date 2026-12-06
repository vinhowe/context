<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { tick, untrack } from "svelte";
  import type { BoardArchiveNotice } from "#lib/board-archive";
  import { submitSwitcherForm } from "#lib/board-switcher-actions";
  import {
    flattenBoardRows,
    type FolderFilter,
    makeEditBoardForm,
    queryBoardSwitcher,
    resolveNextFolderFilter,
    resolveSwitcherKeyAction,
    stepSwitcherIndex,
    type SwitcherFormState,
    type SwitcherKeyMode,
  } from "#lib/board-switcher-model";
  import type { BoardSummary, FolderSummary } from "#lib/boards-api";
  import BoardSwitcherFolders from "#lib/components/BoardSwitcherFolders.svelte";
  import BoardSwitcherForms from "#lib/components/BoardSwitcherForms.svelte";
  import BoardSwitcherRow from "#lib/components/BoardSwitcherRow.svelte";
  import { Button, FloatingSurface, Icon, Kbd } from "@context/ui";

  interface Props {
    open: boolean;
    activeBoardId: string;
    boards: BoardSummary[];
    folders: FolderSummary[];
    archiveNotice: BoardArchiveNotice | null;
    onSelectBoard: (boardId: string) => void;
    onToggleArchiveBoard: (board: BoardSummary) => Promise<void>;
    onUndoArchive: () => Promise<void>;
    onDismissArchiveNotice: () => void;
    onDeletedActiveBoard: (boardId: string) => void;
    onRefreshMetadata: () => Promise<void>;
    onClose: () => void;
  }

  const {
    open,
    activeBoardId,
    boards,
    folders,
    archiveNotice,
    onSelectBoard,
    onToggleArchiveBoard,
    onUndoArchive,
    onDismissArchiveNotice,
    onDeletedActiveBoard,
    onRefreshMetadata,
    onClose,
  }: Props = $props();

  const copyStore = getCopyStore();
  const filterPh = $derived(copyText(copyStore, "boards.filter_placeholder"));

  let query = $state("");
  let archiveExpanded = $state<boolean | null>(null);
  let requestedFolderFilter = $state<FolderFilter>({ kind: "all" });
  let rawSelectedIndex = $state(0);
  let form = $state<SwitcherFormState | null>(null);
  let busy = $state(false);
  let errorMsg = $state<string | null>(null);
  let filterEl: HTMLInputElement | undefined = $state();
  let dialogEl: HTMLDialogElement | undefined = $state();
  let archivedListEl: HTMLDivElement | undefined = $state();
  let wasOpen = false;
  let wasFormOpen = false;

  const folderFilter = $derived(resolveNextFolderFilter(requestedFolderFilter, folders));
  const queryRes = $derived(
    open ? queryBoardSwitcher(boards, folders, { query, folderFilter }) : { sections: [], archivedBoards: [] },
  );
  const sections = $derived(queryRes.sections);
  const archivedBoards = $derived(queryRes.archivedBoards);
  const activeRowCount = $derived(sections.reduce((acc, s) => acc + s.boards.length, 0));
  const activeIsArchived = $derived(boards.some((b) => b.id === activeBoardId && b.archived));
  const showArchivedRows = $derived(
    archiveExpanded ?? (activeIsArchived || (query.trim().length > 0 && activeRowCount === 0)),
  );
  const flatRows = $derived(flattenBoardRows(sections, showArchivedRows ? archivedBoards : []));
  const selectedIndex = $derived(flatRows.length === 0 ? 0 : Math.min(rawSelectedIndex, flatRows.length - 1));
  const rowIndexMap = $derived(new Map(flatRows.map((b, i) => [b.id, i])));

  $effect(() => {
    const el = dialogEl;
    if (!open || !el) return;
    if (!el.open) el.showModal();
    return () => {
      if (el.open) el.close();
    };
  });

  $effect(() => {
    if (!open) {
      wasOpen = false;
      return;
    }
    if (wasOpen) return;
    wasOpen = true;
    untrack(() => {
      query = "";
      form = null;
      errorMsg = null;
      archiveExpanded = null;
      rawSelectedIndex = Math.max(
        0,
        flatRows.findIndex((b) => b.id === activeBoardId),
      );
      void onRefreshMetadata();
      void tick().then(() => (filterEl ?? dialogEl)?.focus());
    });
  });

  $effect(() => {
    if (!open) {
      wasFormOpen = false;
      return;
    }
    const hasForm = form !== null;
    if (wasFormOpen && !hasForm) {
      void tick().then(() => (filterEl ?? dialogEl)?.focus());
    }
    wasFormOpen = hasForm;
  });

  function toggleArchivedSection(): void {
    const next = !showArchivedRows;
    archiveExpanded = next;
    if (next) void tick().then(() => archivedListEl?.scrollIntoView({ block: "nearest" }));
  }

  function openBoard(boardId: string): void {
    onClose();
    if (boardId !== activeBoardId) onSelectBoard(boardId);
  }

  async function handleFormSubmit(): Promise<void> {
    if (!form || busy) return;
    const submittedForm = form;
    busy = true;
    errorMsg = null;
    try {
      const outcome = await submitSwitcherForm(submittedForm, activeBoardId);
      if (
        submittedForm.kind === "confirm_delete_folder" &&
        folderFilter.kind === "folder" &&
        folderFilter.folderId === submittedForm.folder.id
      ) {
        requestedFolderFilter = { kind: "all" };
      }
      form = null;
      if (outcome.switchedBoardId) {
        await onRefreshMetadata();
        openBoard(outcome.switchedBoardId);
      } else if (outcome.deletedActiveBoardId) {
        onClose();
        onDeletedActiveBoard(outcome.deletedActiveBoardId);
      } else {
        await onRefreshMetadata();
      }
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : "Action failed";
    } finally {
      busy = false;
    }
  }

  async function handleToggleArchive(board: BoardSummary): Promise<void> {
    if (busy) return;
    busy = true;
    errorMsg = null;
    try {
      await onToggleArchiveBoard(board);
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : "Could not update board";
    } finally {
      busy = false;
    }
  }

  async function handleUndoArchive(): Promise<void> {
    if (busy) return;
    busy = true;
    errorMsg = null;
    try {
      await onUndoArchive();
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : "Could not undo";
    } finally {
      busy = false;
    }
  }

  function detectKeyMode(target: EventTarget | null): SwitcherKeyMode {
    if (form !== null) return "form";
    if (target === filterEl) return "filter";
    if (target instanceof HTMLElement && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return "form";
    return "list";
  }

  function handleCancel(e: Event): void {
    e.preventDefault();
    if (form) form = null;
    else onClose();
  }

  function handleNativeClose(): void {
    if (open) onClose();
  }

  function handleBackdropPointerDown(e: PointerEvent): void {
    if (e.target === dialogEl) onClose();
  }

  function handleKeyDown(e: KeyboardEvent): void {
    e.stopPropagation();
    const isButtonTarget = e.target instanceof HTMLElement && e.target.closest("button, a") !== null;
    const action = resolveSwitcherKeyAction(
      { key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, isButtonTarget },
      detectKeyMode(e.target),
    );
    if (action.kind === "escape") {
      if (form) {
        e.preventDefault();
        form = null;
      }
    } else if (action.kind === "move") {
      e.preventDefault();
      rawSelectedIndex = stepSwitcherIndex(selectedIndex, action.delta, flatRows.length);
    } else if (action.kind === "open") {
      const row = flatRows[selectedIndex];
      if (!row) return;
      e.preventDefault();
      openBoard(row.id);
    } else if (action.kind === "toggle_archive") {
      const row = flatRows[selectedIndex];
      if (!row) return;
      e.preventDefault();
      void handleToggleArchive(row);
    }
  }
</script>

{#if open}
  <dialog
    bind:this={dialogEl}
    data-board-switcher
    aria-label={copyText(copyStore, "boards.switcher_dialog_label").text}
    class="fixed inset-0 m-0 hidden h-full max-h-none w-full max-w-none items-start justify-center overflow-hidden border-0 bg-transparent px-3 pt-[max(1rem,min(2.5rem,8dvh),env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] text-inherit outline-none open:flex sm:px-4 backdrop:bg-background/55 backdrop:backdrop-blur-[2px]"
    oncancel={handleCancel}
    onclose={handleNativeClose}
    onpointerdown={handleBackdropPointerDown}
    onkeydown={handleKeyDown}
  >
    <FloatingSurface kind="dialog" class="flex max-h-full w-full max-w-2xl flex-col gap-3 overflow-y-auto">
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 class="text-sm font-semibold text-foreground"><Copy id="boards.switcher_title" /></h2>
          <p class="mt-0.5 text-xs text-muted-foreground"><Copy id="boards.switcher_subtitle" /></p>
        </div>
        <div class="flex items-center gap-1">
          <Button data-folder-create variant="outline" onclick={() => (form = { kind: "create_folder", name: "" })}>
            <Icon name="folder-plus" class="size-3.5" />
            <Copy id="folders.new_folder" />
          </Button>
          <Button
            data-board-create
            variant="default"
            onclick={() =>
              (form = {
                kind: "create_board",
                title: "",
                folderId: folderFilter.kind === "folder" ? folderFilter.folderId : null,
                tagsText: "",
              })}
          >
            <Icon name="plus" class="size-3.5" />
            <Copy id="boards.new_board" />
          </Button>
          <Button size="icon" variant="ghost" aria-label="Close board switcher" onclick={onClose}>
            <Icon name="x" class="size-3.5" />
          </Button>
        </div>
      </div>

      {#if form}
        <BoardSwitcherForms
          {form}
          {folders}
          {busy}
          onChange={(next: SwitcherFormState) => (form = next)}
          onSubmit={() => void handleFormSubmit()}
          onCancel={() => (form = null)}
        />
      {/if}

      {#if errorMsg}
        <div class="rounded-control border border-border bg-muted px-2.5 py-1.5 text-xs text-destructive">
          {errorMsg}
        </div>
      {/if}

      {#if archiveNotice}
        <div
          role="status"
          data-switcher-archive-notice
          class="flex items-center justify-between gap-2 rounded-control border border-border bg-muted/60 px-2.5 py-1.5 text-xs text-foreground"
        >
          <span class="flex min-w-0 items-center gap-1.5 truncate">
            <Icon
              name={archiveNotice.archived ? "archive" : "archive-restore"}
              class="size-3.5 shrink-0 text-muted-foreground"
            />
            <span class="truncate">
              <Copy
                id={archiveNotice.archived ? "boards.archived_notice" : "boards.unarchived_notice"}
                params={{ title: archiveNotice.title }}
              />
            </span>
          </span>
          <span class="flex shrink-0 items-center gap-1">
            {#if archiveNotice.archived}
              <Button
                size="sm"
                variant="outline"
                data-switcher-archive-undo
                class="h-6 px-2 text-xs"
                onclick={() => void handleUndoArchive()}
              >
                <Icon name="undo" class="size-3" />
                <Copy id="boards.undo_action" />
              </Button>
            {/if}
            <Button
              size="icon"
              variant="ghost"
              class="size-5"
              aria-label="Dismiss notice"
              onclick={onDismissArchiveNotice}
            >
              <Icon name="x" class="size-3" />
            </Button>
          </span>
        </div>
      {/if}

      <div class="flex h-8 items-center gap-2 rounded-control border border-border bg-background px-2.5">
        <Icon name="search" class="size-3.5 shrink-0 text-muted-foreground" />
        <input
          bind:this={filterEl}
          bind:value={query}
          type="text"
          placeholder={filterPh.text}
          class="h-full w-full bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
        />
        <Kbd>Esc</Kbd>
      </div>

      <BoardSwitcherFolders
        {folders}
        {folderFilter}
        onSelectFilter={(next: FolderFilter) => (requestedFolderFilter = next)}
        onRenameFolder={(folder: FolderSummary) => (form = { kind: "rename_folder", folder, name: folder.name })}
        onDeleteFolder={(folder: FolderSummary) => (form = { kind: "confirm_delete_folder", folder })}
      />

      <div
        class="min-h-24 max-h-72 overflow-y-auto rounded-panel border border-border bg-background/50 p-1"
        role="listbox"
      >
        {#if activeRowCount === 0 && archivedBoards.length === 0}
          <div class="px-3 py-6 text-center text-xs text-muted-foreground">
            <Copy id="boards.empty" />
          </div>
        {:else}
          {#each sections as section (section.kind === "folder" ? section.folder.id : "__unfiled__")}
            <div class="px-2 pt-2 pb-1 text-2xs font-medium text-muted-foreground">
              {#if section.kind === "folder"}
                {section.folder.name}
              {:else}
                <Copy id="boards.unfiled_section" />
              {/if}
            </div>
            {#each section.boards as board (board.id)}
              {@const idx = rowIndexMap.get(board.id) ?? 0}
              <BoardSwitcherRow
                {board}
                isCurrent={board.id === activeBoardId}
                highlighted={idx === selectedIndex}
                onHover={() => (rawSelectedIndex = idx)}
                onOpen={() => openBoard(board.id)}
                onEdit={() => (form = makeEditBoardForm(board))}
                onToggleArchive={() => void handleToggleArchive(board)}
                onDelete={() => (form = { kind: "confirm_delete_board", board })}
              />
            {/each}
          {/each}

          {#if archivedBoards.length > 0}
            <div class={activeRowCount > 0 ? "mt-1.5 border-t border-border/70 pt-1" : ""}>
              <button
                type="button"
                data-archived-section-toggle
                aria-expanded={showArchivedRows}
                class="flex h-7 w-full items-center gap-1.5 rounded-control px-2 text-left text-2xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                onclick={toggleArchivedSection}
              >
                <Icon
                  name="chevron-right"
                  class="size-3 shrink-0 transition-transform {showArchivedRows ? 'rotate-90' : ''}"
                />
                <Icon name="archive" class="size-3 shrink-0" />
                <span class="truncate"><Copy id="boards.archived_section" /></span>
                <span class="ml-auto shrink-0 text-3xs tabular-nums">{archivedBoards.length}</span>
              </button>
              {#if showArchivedRows}
                <div bind:this={archivedListEl} class="mt-0.5 space-y-0.5">
                  {#each archivedBoards as board (board.id)}
                    {@const idx = rowIndexMap.get(board.id) ?? 0}
                    <BoardSwitcherRow
                      {board}
                      isCurrent={board.id === activeBoardId}
                      highlighted={idx === selectedIndex}
                      onHover={() => (rawSelectedIndex = idx)}
                      onOpen={() => openBoard(board.id)}
                      onEdit={() => (form = makeEditBoardForm(board))}
                      onToggleArchive={() => void handleToggleArchive(board)}
                      onDelete={() => (form = { kind: "confirm_delete_board", board })}
                    />
                  {/each}
                </div>
              {/if}
            </div>
          {/if}
        {/if}
      </div>
    </FloatingSurface>
  </dialog>
{/if}
