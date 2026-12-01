<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { Archive, FolderPlus, Plus, Search, X } from "@lucide/svelte";
  import { tick, untrack } from "svelte";
  import { submitSwitcherForm, toggleBoardArchived } from "#lib/board-switcher-actions";
  import {
    filterBoards,
    flattenBoardRows,
    type FolderFilter,
    groupBoardsByFolder,
    makeEditBoardForm,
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
  import Button from "#lib/components/ui/button/Button.svelte";
  import Kbd from "#lib/components/ui/kbd/Kbd.svelte";

  interface Props {
    open: boolean;
    activeBoardId: string;
    boards: BoardSummary[];
    folders: FolderSummary[];
    onSelectBoard: (boardId: string) => void;
    onDeletedActiveBoard: (boardId: string) => void;
    onRefreshMetadata: () => Promise<void>;
    onClose: () => void;
  }

  const {
    open,
    activeBoardId,
    boards,
    folders,
    onSelectBoard,
    onDeletedActiveBoard,
    onRefreshMetadata,
    onClose,
  }: Props = $props();

  const copyStore = getCopyStore();
  const filterPh = $derived(copyText(copyStore, "boards.filter_placeholder"));

  let query = $state("");
  let showArchived = $state(false);
  let folderFilter = $state<FolderFilter>({ kind: "all" });
  let selectedIndex = $state(0);
  let form = $state<SwitcherFormState | null>(null);
  let busy = $state(false);
  let errorMsg = $state<string | null>(null);
  let filterEl: HTMLInputElement | undefined = $state();
  let dialogEl: HTMLDialogElement | undefined = $state();
  let wasOpen = false;
  let wasFormOpen = false;

  const filtered = $derived(filterBoards(boards, folders, { query, folderFilter, showArchived }));
  const sections = $derived(groupBoardsByFolder(filtered, folders, folderFilter));
  const flatRows = $derived(flattenBoardRows(sections));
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
      selectedIndex = Math.max(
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

  $effect(() => {
    const next = resolveNextFolderFilter(folderFilter, folders);
    if (next !== folderFilter) folderFilter = next;
  });

  $effect(() => {
    if (selectedIndex >= flatRows.length) selectedIndex = Math.max(0, flatRows.length - 1);
  });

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
        folderFilter = { kind: "all" };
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
      await toggleBoardArchived(board);
      await onRefreshMetadata();
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : "Could not update board";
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
      selectedIndex = stepSwitcherIndex(selectedIndex, action.delta, flatRows.length);
    } else if (action.kind === "open") {
      const row = flatRows[selectedIndex];
      if (!row) return;
      e.preventDefault();
      openBoard(row.id);
    }
  }
</script>

{#if open}
  <dialog
    bind:this={dialogEl}
    data-board-switcher
    aria-label="Board Switcher"
    class="fixed inset-0 m-0 hidden h-full max-h-none w-full max-w-none items-start justify-center overflow-hidden border-0 bg-transparent px-3 pt-[max(1rem,min(2.5rem,8dvh),env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] text-inherit outline-none open:flex sm:px-4 backdrop:bg-foreground/15 backdrop:backdrop-blur-[2px]"
    oncancel={handleCancel}
    onclose={handleNativeClose}
    onpointerdown={handleBackdropPointerDown}
    onkeydown={handleKeyDown}
  >
    <div
      class="flex max-h-full w-full max-w-2xl flex-col gap-3 overflow-y-auto rounded-[calc(var(--radius-control)+var(--inset-panel))] border border-border bg-surface/95 p-3 shadow-xl backdrop-blur-xl"
    >
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 class="text-sm font-semibold text-foreground"><Copy id="boards.switcher_title" /></h2>
          <p class="mt-0.5 text-xs text-muted-foreground"><Copy id="boards.switcher_subtitle" /></p>
        </div>
        <div class="flex items-center gap-1">
          <Button data-folder-create variant="outline" onclick={() => (form = { kind: "create_folder", name: "" })}>
            <FolderPlus class="size-3.5" />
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
            <Plus class="size-3.5" />
            <Copy id="boards.new_board" />
          </Button>
          <Button size="icon" variant="ghost" aria-label="Close board switcher" onclick={onClose}>
            <X class="size-3.5" />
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

      <div class="flex flex-wrap items-center gap-2">
        <div
          class="flex h-8 min-w-32 flex-1 items-center gap-2 rounded-control border border-border bg-background px-2.5"
        >
          <Search class="size-3.5 shrink-0 text-muted-foreground" />
          <input
            bind:this={filterEl}
            bind:value={query}
            type="text"
            placeholder={filterPh.text}
            class="h-full w-full bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
          />
          <Kbd>Esc</Kbd>
        </div>
        <Button
          variant={showArchived ? "default" : "outline"}
          class="h-8"
          onclick={() => (showArchived = !showArchived)}
        >
          <Archive class="size-3.5" />
          <Copy id="boards.show_archived" />
        </Button>
      </div>

      <BoardSwitcherFolders
        {folders}
        {folderFilter}
        onSelectFilter={(next: FolderFilter) => (folderFilter = next)}
        onRenameFolder={(folder: FolderSummary) => (form = { kind: "rename_folder", folder, name: folder.name })}
        onDeleteFolder={(folder: FolderSummary) => (form = { kind: "confirm_delete_folder", folder })}
      />

      <div
        class="min-h-24 max-h-72 overflow-y-auto rounded-panel border border-border bg-background/50 p-1"
        role="listbox"
      >
        {#if flatRows.length === 0}
          <div class="px-3 py-6 text-center text-xs text-muted-foreground">
            <Copy id="boards.empty" />
          </div>
        {:else}
          {#each sections as section (section.kind === "folder" ? section.folder.id : "__unfiled__")}
            <div class="px-2 pt-2 pb-1 text-[11px] font-medium text-muted-foreground">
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
                onHover={() => (selectedIndex = idx)}
                onOpen={() => openBoard(board.id)}
                onEdit={() => (form = makeEditBoardForm(board))}
                onToggleArchive={() => void handleToggleArchive(board)}
                onDelete={() => (form = { kind: "confirm_delete_board", board })}
              />
            {/each}
          {/each}
        {/if}
      </div>
    </div>
  </dialog>
{/if}
