<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { tick } from "svelte";
  import { type BoardSearchHit, type BoardSummary, searchWorkspace } from "#lib/boards-api";
  import { FloatingSurface, Icon, Kbd, watch } from "@context/ui";
  import ShortcutHint from "#lib/components/ShortcutHint.svelte";
  import { buildPaletteItems, type PaletteItem, resolvePaletteKeyAction, stepPaletteIndex } from "#lib/palette-model";
  import type { ActionDescriptor } from "#lib/wasm/bridge";

  interface Props {
    open: boolean;
    isGuest: boolean;
    boards: BoardSummary[];
    activeBoardId: string;
    search: (query: string) => ActionDescriptor[];
    onRun: (actionId: string) => void;
    onSelectBoard: (boardId: string) => void;
    onClose: () => void;
  }

  const { open, isGuest, boards, activeBoardId, search, onRun, onSelectBoard, onClose }: Props = $props();

  const copyStore = getCopyStore();
  const placeholderCopy = $derived(copyText(copyStore, isGuest ? "palette.placeholder" : "search.placeholder"));

  let query = $state("");
  let selectedIndex = $state(0);
  let searchHits = $state<BoardSearchHit[]>([]);
  let searching = $state(false);
  let dialogEl: HTMLDialogElement | undefined = $state();
  let inputEl: HTMLInputElement | undefined = $state();
  let searchSeq = 0;
  let lastQuery = "";

  const actions = $derived(open ? search(query) : []);
  const items = $derived(open ? buildPaletteItems({ actions, boards, searchHits, query, isGuest }) : []);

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
      lastQuery = "";
      return;
    }
    query = "";
    lastQuery = "";
    searchHits = [];
    searching = false;
    selectedIndex = 0;
    void tick().then(() => inputEl?.focus());
  });

  $effect(() => {
    if (!open) return;
    if (query !== lastQuery) {
      lastQuery = query;
      selectedIndex = 0;
    }
  });

  $effect(() => {
    if (selectedIndex >= items.length) {
      selectedIndex = Math.max(0, items.length - 1);
    }
  });

  watch(
    () => ({ isOpen: open, guest: isGuest, trimmed: query.trim() }),
    ({ isOpen, guest, trimmed }) => {
      if (!isOpen || guest || !trimmed) {
        searchSeq += 1;
        searchHits = [];
        searching = false;
        return;
      }
      const seq = ++searchSeq;
      const ac = new AbortController();
      searching = true;
      const timer = window.setTimeout(() => {
        void searchWorkspace(trimmed, { includeArchived: false }, ac.signal)
          .then((res) => {
            if (seq === searchSeq && !ac.signal.aborted) searchHits = res.results;
          })
          .catch(() => {
            if (seq === searchSeq && !ac.signal.aborted) searchHits = [];
          })
          .finally(() => {
            if (seq === searchSeq) searching = false;
          });
      }, 150);
      return () => {
        window.clearTimeout(timer);
        ac.abort();
      };
    },
  );

  function executeItem(item: PaletteItem | undefined): void {
    if (!item) return;
    if (item.kind === "action") {
      if (!item.action.enabled) return;
      onRun(item.action.id);
      onClose();
      return;
    }
    const boardId = item.kind === "board" ? item.board.id : item.hit.board_id;
    onSelectBoard(boardId);
    onClose();
  }

  function handleCancel(e: Event): void {
    e.preventDefault();
    onClose();
  }

  function handleNativeClose(): void {
    if (open) onClose();
  }

  function handleBackdropPointerDown(e: PointerEvent): void {
    if (e.target === dialogEl) onClose();
  }

  function handleKeyDown(e: KeyboardEvent): void {
    e.stopPropagation();
    const action = resolvePaletteKeyAction(e, document.activeElement === inputEl);
    if (action === "next") {
      e.preventDefault();
      selectedIndex = stepPaletteIndex(selectedIndex, 1, items.length);
    } else if (action === "prev") {
      e.preventDefault();
      selectedIndex = stepPaletteIndex(selectedIndex, -1, items.length);
    } else if (action === "execute") {
      e.preventDefault();
      executeItem(items[selectedIndex]);
    }
  }
</script>

{#if open}
  <dialog
    bind:this={dialogEl}
    aria-label="Command Palette"
    class="fixed inset-0 m-0 hidden h-full max-h-none w-full max-w-none items-start justify-center overflow-hidden border-0 bg-transparent px-3 pt-[max(1rem,min(3.5rem,12dvh),env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] text-inherit open:flex sm:px-4 backdrop:bg-background/55 backdrop:backdrop-blur-[2px]"
    oncancel={handleCancel}
    onclose={handleNativeClose}
    onpointerdown={handleBackdropPointerDown}
    onkeydown={handleKeyDown}
  >
    <FloatingSurface kind="palette" class="flex max-h-full w-full max-w-md flex-col">
      <div class="flex h-10 shrink-0 items-center gap-2 border-b border-pod-border px-3">
        <Icon name="search" class="size-3.5 shrink-0 text-muted-foreground" />
        <input
          bind:this={inputEl}
          bind:value={query}
          type="text"
          placeholder={placeholderCopy.text}
          class="h-full w-full bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
        />
        <Kbd><span>Esc</span></Kbd>
      </div>

      <div class="min-h-0 max-h-72 flex-1 overflow-y-auto p-1" role="menu">
        {#if items.length === 0}
          <div class="px-3 py-6 text-center text-xs text-muted-foreground">
            <Copy id={searching ? "search.searching" : isGuest ? "palette.empty" : "search.empty"} />
          </div>
        {:else}
          {#each items as item, idx (item.key)}
            {@const highlighted = idx === selectedIndex}
            {@const disabled = item.kind === "action" && !item.action.enabled}
            {@const check = item.kind === "action" ? (item.action.check ?? null) : null}
            {@const role =
              check?.kind === "checkbox" ? "menuitemcheckbox" : check?.kind === "radio" ? "menuitemradio" : "menuitem"}
            {@const checkMixed = Boolean(check?.mixed)}
            <button
              type="button"
              {role}
              aria-checked={check ? (checkMixed ? "mixed" : check.checked) : undefined}
              aria-disabled={disabled}
              data-palette-item=""
              data-palette-highlighted={highlighted ? "true" : undefined}
              data-palette-action={item.kind === "action" ? item.action.id : undefined}
              data-check-kind={check?.kind}
              data-checked={check ? (checkMixed ? "mixed" : String(check.checked)) : undefined}
              class="flex min-h-8 w-full items-center justify-between gap-2 rounded-control px-2.5 py-1 text-left text-xs transition-colors {highlighted
                ? 'bg-pod-hover text-foreground'
                : 'text-foreground/90 hover:bg-pod-hover'} {disabled
                ? 'cursor-not-allowed opacity-45'
                : 'cursor-pointer'}"
              onpointermove={() => (selectedIndex = idx)}
              onfocus={() => (selectedIndex = idx)}
              onclick={() => executeItem(item)}
            >
              {#if item.kind === "action"}
                <span class="flex min-w-0 items-center gap-2 truncate">
                  <span aria-hidden="true" class="flex size-3.5 shrink-0 items-center justify-center">
                    {#if check?.kind === "checkbox"}
                      <span
                        data-palette-checkbox={checkMixed ? "mixed" : check.checked ? "checked" : "unchecked"}
                        class="flex size-3.5 items-center justify-center rounded-[4px] border transition-colors {check.checked ||
                        checkMixed
                          ? 'border-foreground bg-foreground text-background'
                          : 'border-foreground/30 bg-transparent'}"
                      >
                        {#if checkMixed}
                          <Icon name="minus" class="size-2.5" strokeWidth={2.75} />
                        {:else if check.checked}
                          <Icon name="check" class="size-2.5" strokeWidth={2.75} />
                        {/if}
                      </span>
                    {:else if check?.kind === "radio" && check.checked}
                      <span data-palette-radio-check="active" class="flex items-center justify-center text-foreground">
                        <Icon name="check" class="size-3.5" strokeWidth={2.25} />
                      </span>
                    {/if}
                  </span>
                  <span class="truncate font-medium"><Copy id={item.action.copy_id} /></span>
                  {#if !item.action.enabled && item.action.disabled_reason_copy_id}
                    <span class="truncate text-[11px] text-muted-foreground">
                      <Copy id={item.action.disabled_reason_copy_id} />
                    </span>
                  {/if}
                </span>
                <span class="flex shrink-0 items-center gap-2">
                  <span class="ui-trim text-[11px] text-muted-foreground">{item.action.category}</span>
                  {#if item.action.shortcut}
                    <ShortcutHint shortcut={item.action.shortcut} />
                  {/if}
                </span>
              {:else if item.kind === "board"}
                <span class="flex min-w-0 items-center gap-2 truncate">
                  <Icon name="layers" class="size-3.5 shrink-0 text-muted-foreground" />
                  <span class="truncate font-medium">{item.board.title}</span>
                  {#if item.board.id === activeBoardId}
                    <span
                      class="shrink-0 whitespace-nowrap rounded-sm border border-border bg-surface px-1 py-0.5 text-3xs"
                    >
                      <Copy id="boards.current_badge" />
                    </span>
                  {/if}
                </span>
                <span class="shrink-0 text-[11px] text-muted-foreground"><Copy id="search.board_badge" /></span>
              {:else}
                <span class="flex min-w-0 flex-1 items-center gap-2 truncate">
                  <Icon name="file-search" class="size-3.5 shrink-0 text-muted-foreground" />
                  <span class="flex min-w-0 flex-1 flex-col truncate">
                    <span class="truncate font-medium">{item.hit.board_title}</span>
                    {#if item.hit.snippet}
                      <span class="truncate text-[11px] text-muted-foreground">{item.hit.snippet}</span>
                    {/if}
                  </span>
                </span>
                <span class="shrink-0 text-[11px] text-muted-foreground"><Copy id="search.hit_badge" /></span>
              {/if}
            </button>
          {/each}
        {/if}
      </div>
    </FloatingSurface>
  </dialog>
{/if}
