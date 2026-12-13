<script lang="ts">
  import { onMount, untrack } from "svelte";

  import { nav } from "../keys/nav.svelte";
  import { copy, plain, type CopyRef } from "../lib/copy";
  import { mruStore } from "../lib/mru.svelte";
  import {
    matchDestinationShortcut,
    scheduleProviderSearch,
    type ExternalQuickItem,
    type PaletteDestinationHost,
    type SurfacePaletteItem,
    type SurfacePaletteProvider,
  } from "../lib/palette-provider";
  import {
    serializeQuickItem,
    type QuickSwitcherFocusRequest,
    type QuickSwitcherOverlayBridge,
    type QuickSwitcherOverlayEvent,
    type QuickSwitcherOverlayKey,
    type QuickSwitcherOverlaySnapshot,
  } from "../lib/quickSwitcherOverlay";
  import {
    deletePrevWord,
    describeQuickPending,
    stepQuickVim,
    type QuickVimMode,
    type QuickVimOutcome,
  } from "../lib/quickVim";
  import {
    initialQuickIndex,
    rankQuickItems,
    type QuickAction,
    type QuickActionId,
    type QuickSection,
    type SwitchTarget,
  } from "../lib/switcher";
  import { Icon, Kbd, cn } from "@context/ui";
  import PaletteDialog from "./PaletteDialog.svelte";
  import SwitcherRow from "./SwitcherRow.svelte";
  import Text from "./Text.svelte";

  const {
    targets,
    currentKey,
    hasOutliner = false,
    hasCanvas = false,
    providers = [],
    paletteDestination,
    overlayBridge,
    onSelectTarget,
    onSplitTarget,
    onSelectAction,
  }: {
    targets: readonly SwitchTarget[];
    currentKey: string | null;
    hasOutliner?: boolean | undefined;
    hasCanvas?: boolean | undefined;
    providers?: readonly SurfacePaletteProvider[] | undefined;
    paletteDestination?: PaletteDestinationHost | undefined;
    overlayBridge?: QuickSwitcherOverlayBridge | undefined;
    onSelectTarget: (target: SwitchTarget) => void;
    onSplitTarget?: ((target: SwitchTarget) => void) | undefined;
    onSelectAction: (action: QuickActionId) => void;
  } = $props();

  let query = $state("");
  let querySeq = $state(0);
  let asyncHits = $state<SurfacePaletteItem[]>([]);
  let vimMode = $state<QuickVimMode>("insert");
  let pendingCount = $state("");
  let pendingG = $state(false);
  let focusRequest = $state<QuickSwitcherFocusRequest>({ seq: 1, target: "input", caret: "end" });
  let dialogEl: HTMLElement | undefined = $state();
  let inputEl: HTMLInputElement | undefined = $state();

  const makeAction = (actionId: QuickActionId, titleId: string, shortcut: string, keywords: string): QuickAction => ({
    kind: "action",
    key: `action:${actionId}`,
    actionId,
    title: plain(copy(titleId)),
    shortcut,
    keywords,
  });

  const actions = $derived<readonly QuickAction[]>([
    makeAction("newThread", "agents.switcher.action_new_thread", "gn", "new start thread agent compose"),
    makeAction("goIssues", "agents.switcher.action_issues", "gi", "issues backlog ready list"),
    makeAction("goVerify", "agents.switcher.action_verify", "gv", "verify review queue approve"),
    makeAction(
      "goProviders",
      "agents.switcher.action_settings",
      navigator.userAgent.includes("Mac") ? "⌘," : "Ctrl+,",
      "settings machines providers setup ssh antigravity claude codex install auth login remote",
    ),
    ...(hasOutliner
      ? [
          makeAction(
            "goOutliner",
            "agents.switcher.action_outliner",
            "go",
            "outliner notes threads glance today sidebar",
          ),
        ]
      : []),
    ...(hasCanvas
      ? [makeAction("goCanvas", "agents.switcher.action_canvas", "gc", "canvas board whiteboard draw sketch")]
      : []),
  ]);

  const rows = $derived(rankQuickItems({ targets, actions, mruKeys: mruStore.entries, query, providers, asyncHits }));
  const grouped = $derived(query.trim() === "");
  let rawSelected = $derived.by(() => {
    const currentQuery = query;
    return untrack(() => initialQuickIndex(rows, currentQuery, currentKey));
  });
  const selected = $derived(rows.length === 0 ? 0 : Math.min(rawSelected, rows.length - 1));
  const selectedItem = $derived(rows[selected]?.item ?? null);
  const currentDest = $derived(paletteDestination ? paletteDestination.getCurrent() : undefined);
  const destRelevant = $derived(
    selectedItem?.kind === "surface_item"
      ? Boolean(selectedItem.usesDestination)
      : selectedItem?.kind === "action"
        ? selectedItem.actionId === "newThread"
        : selectedItem?.kind === "command"
          ? selectedItem.key === "browser:new-tab"
          : false,
  );
  let lastPointerX = -1;
  let lastPointerY = -1;
  const pendingText = $derived(describeQuickPending({ count: pendingCount, pendingG }));

  $effect(() => scheduleProviderSearch(providers, query, (hits) => (asyncHits = hits)));

  const SECTION_COPY: Record<QuickSection, CopyRef> = {
    commands: copy("agents.switcher.section_commands"),
    boards: copy("agents.switcher.section_boards"),
    recent: copy("agents.switcher.section_recent"),
    issues: copy("agents.switcher.section_issues"),
    threads: copy("agents.switcher.section_threads"),
    actions: copy("agents.switcher.section_actions"),
  };

  function close(): void {
    mruStore.close();
    nav.leaveEditor();
  }

  function runItem(item: (typeof rows)[number]["item"], split: boolean): void {
    if (item.kind === "surface_item") {
      (split && item.onSplit ? item.onSplit : item.run)();
      return;
    }
    if (item.kind === "command") {
      (split && item.onSplit ? item.onSplit : item.run)();
      return;
    }
    if (item.kind === "action") return onSelectAction(item.actionId);
    (split && onSplitTarget ? onSplitTarget : onSelectTarget)(item);
  }

  function choose(index: number, split = false): void {
    const item = rows[index]?.item;
    if (!item || (item.kind === "command" && item.enabled === false)) return;
    mruStore.close();
    runItem(item, split);
    nav.leaveEditor();
  }

  function canSplitSelected(): boolean {
    const item = rows[selected]?.item;
    if (!item) return false;
    if (item.kind === "surface_item" || item.kind === "command") return Boolean(item.onSplit);
    return item.kind === "thread" && Boolean(onSplitTarget);
  }

  function trySplitShortcut(event: {
    readonly key: string;
    readonly shiftKey: boolean;
    readonly repeat: boolean;
    readonly metaKey: boolean;
    readonly ctrlKey: boolean;
    readonly altKey: boolean;
  }): boolean {
    const isShiftEnter = event.key === "Enter" && event.shiftKey && !event.repeat;
    if (!isShiftEnter || event.metaKey || event.ctrlKey || event.altKey || !canSplitSelected()) return false;
    choose(selected, true);
    return true;
  }

  function focusInput(caret: "start" | "end"): void {
    vimMode = "insert";
    pendingCount = "";
    pendingG = false;
    if (overlayBridge) {
      focusRequest = { seq: focusRequest.seq + 1, target: "input", caret };
      return;
    }
    if (!inputEl) return;
    inputEl.focus();
    const pos = caret === "start" ? 0 : query.length;
    inputEl.setSelectionRange(pos, pos);
  }

  function blurToDialog(): void {
    if (overlayBridge) {
      focusRequest = { seq: focusRequest.seq + 1, target: "dialog" };
      return;
    }
    inputEl?.blur();
    dialogEl?.focus({ preventScroll: true });
  }

  function onRowPointerMove(event: PointerEvent, idx: number): void {
    if (event.clientX === lastPointerX && event.clientY === lastPointerY) return;
    lastPointerX = event.clientX;
    lastPointerY = event.clientY;
    if (selected !== idx) rawSelected = idx;
  }

  function clearQuery(focus: boolean): void {
    query = "";
    querySeq += 1;
    if (inputEl) inputEl.value = "";
    if (focus) focusInput("end");
    else blurToDialog();
  }

  function applyOutcome(outcome: QuickVimOutcome): void {
    if (outcome.kind === "close") return close();
    if (outcome.kind === "choose") return choose(outcome.index);
    if (outcome.kind === "pass") return;
    rawSelected = outcome.state.selected;
    vimMode = outcome.state.mode;
    pendingCount = outcome.state.count;
    pendingG = outcome.state.pendingG;
    if (outcome.kind === "focusInput") focusInput(outcome.caret);
    else if (outcome.kind === "clearQuery") clearQuery(outcome.focus);
    else if (outcome.kind === "deleteWord") {
      query = deletePrevWord(query);
      querySeq += 1;
    } else if (outcome.state.mode === "normal" && (overlayBridge || document.activeElement === inputEl)) {
      blurToDialog();
    }
  }

  function currentExternalItem(): ExternalQuickItem | null {
    if (!selectedItem) return null;
    return selectedItem.kind === "surface_item" || selectedItem.kind === "command" ? selectedItem : null;
  }

  function currentLockHandler(): (() => void) | null {
    return selectedItem?.kind === "surface_item" ? (selectedItem.onLockDestination ?? null) : null;
  }

  function applyDestinationKind(kind: "clear" | "lock" | "unassigned" | "new-task", repeat: boolean): boolean {
    if (!paletteDestination) return false;
    if (kind === "clear") {
      if (paletteDestination.getCurrent() === null) return false;
      if (!repeat) paletteDestination.clear();
      return true;
    }
    if (kind === "lock") {
      currentLockHandler()?.();
      clearQuery(true);
      return true;
    }
    const handled = Boolean(paletteDestination.onAltEnter?.(query, kind, currentExternalItem()));
    if (handled) close();
    return handled;
  }

  function runDestinationShortcut(
    event: {
      readonly key: string;
      readonly metaKey: boolean;
      readonly ctrlKey: boolean;
      readonly altKey: boolean;
      readonly shiftKey: boolean;
      readonly repeat: boolean;
    },
    caretAtEnd: boolean,
  ): boolean {
    if (!paletteDestination || vimMode !== "insert") return false;
    const kind = matchDestinationShortcut(event, {
      emptyQuery: query === "",
      caretAtEnd,
      canLock: currentLockHandler() !== null,
    });
    return kind ? applyDestinationKind(kind, event.repeat) : false;
  }

  function refocusInputIfNeeded(event: KeyboardEvent): void {
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
    if (vimMode === "insert" && document.activeElement !== inputEl && plain) inputEl?.focus();
  }

  function onWindowKeyDown(event: KeyboardEvent): void {
    if (event.defaultPrevented || document.querySelector("[data-dev-shield]") !== null) return;
    const caretAtEnd = inputEl?.selectionStart === query.length && inputEl.selectionEnd === query.length;
    if (runDestinationShortcut(event, caretAtEnd) || trySplitShortcut(event)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const state = { mode: vimMode, selected, count: pendingCount, pendingG };
    const outcome = stepQuickVim(state, event, rows.length);
    if (outcome.kind === "pass") {
      refocusInputIfNeeded(event);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    applyOutcome(outcome);
  }

  function handleOverlayKey(key: QuickSwitcherOverlayKey): void {
    const caretAtEnd = key.selectionStart === query.length && key.selectionEnd === query.length;
    if (runDestinationShortcut(key, caretAtEnd) || trySplitShortcut(key)) return;
    const state = { mode: vimMode, selected, count: pendingCount, pendingG };
    const outcome = stepQuickVim(state, { ...key, isComposing: false }, rows.length);
    if (outcome.kind === "pass") return;
    applyOutcome(outcome);
  }

  function handleOverlayEvent(event: QuickSwitcherOverlayEvent): void {
    switch (event.type) {
      case "input":
        query = event.value;
        return;
      case "input-focus":
        vimMode = "insert";
        pendingCount = "";
        pendingG = false;
        return;
      case "keydown":
        handleOverlayKey(event.key);
        return;
      case "hover":
        if (selected !== event.index) rawSelected = event.index;
        return;
      case "choose":
        choose(event.index, event.split);
        return;
      case "clear-query":
        clearQuery(true);
        return;
      case "clear-destination":
        paletteDestination?.clear();
        focusInput("end");
        return;
      case "restore-destination":
        paletteDestination?.restore();
        focusInput("end");
        return;
      case "close":
        close();
        return;
    }
  }

  const overlaySnapshot = $derived.by<QuickSwitcherOverlaySnapshot | null>(() => {
    if (!overlayBridge) return null;
    return {
      query,
      querySeq,
      vimMode,
      pendingText,
      selected,
      grouped,
      currentKey,
      destination: {
        hasHost: Boolean(paletteDestination),
        current: currentDest
          ? {
              label: currentDest.label,
              ...(currentDest.dotClass ? { dotClass: currentDest.dotClass } : {}),
              ...(currentDest.isCustom !== undefined ? { isCustom: currentDest.isCustom } : {}),
            }
          : null,
        relevant: destRelevant,
      },
      rows: rows.map((entry) => ({
        section: entry.section,
        key: entry.item.key,
        positions: [...entry.positions],
        disabled: entry.item.kind === "command" && entry.item.enabled === false,
        item: serializeQuickItem(entry.item),
      })),
      focusRequest: { ...focusRequest },
    };
  });

  onMount(() => {
    paletteDestination?.reset();
    if (!overlayBridge) inputEl?.focus();
  });

  // invariant-ignore: no-unreasoned-effect -- subscribes to events from the external Layer 2 overlay bridge and clears its slot on unmount
  $effect(() => {
    if (!overlayBridge) return;
    const stop = overlayBridge.onEvent(handleOverlayEvent);
    return () => {
      stop();
      overlayBridge.update(null);
    };
  });

  // invariant-ignore: no-unreasoned-effect -- projects reactive QuickSwitcher snapshots over IPC to the external Layer 2 overlay bridge
  $effect(() => {
    if (!overlayBridge || !overlaySnapshot) return;
    overlayBridge.update(overlaySnapshot);
  });

  // invariant-ignore: no-unreasoned-effect -- attaches capture-phase window keyboard handling when rendered inline (no external overlay bridge)
  $effect(() => {
    if (overlayBridge) return;
    window.addEventListener("keydown", onWindowKeyDown, true);
    return () => window.removeEventListener("keydown", onWindowKeyDown, true);
  });
</script>

{#if !overlayBridge}
  <PaletteDialog
    onDialogEl={(el: HTMLElement | undefined) => {
      dialogEl = el;
    }}
    selectedIndex={selected}
    backdropClass="bg-background/55 pt-[14vh]"
    surfaceClass="max-h-[64vh] w-[min(38rem,92vw)]"
    headerClass="h-10 gap-2.5"
    role="dialog"
    aria-modal="true"
    aria-label={plain(copy("agents.switcher.title"))}
    tabindex={-1}
    data-modal-dialog="true"
    data-quick-switcher
    data-switcher-mode={vimMode}
    onClose={close}
  >
    {#snippet header()}
      <Icon name="search" class="size-4 shrink-0 text-muted-foreground" />
      <input
        bind:this={inputEl}
        bind:value={query}
        type="text"
        spellcheck="false"
        autocomplete="off"
        placeholder={plain(copy("agents.switcher.placeholder"))}
        aria-label={plain(copy("agents.switcher.title"))}
        onfocus={() => {
          vimMode = "insert";
          pendingCount = "";
          pendingG = false;
        }}
        class={cn(
          "min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-muted-foreground",
          vimMode === "normal" ? "text-muted-foreground" : "text-foreground",
        )}
      />
      {#if query}
        <button
          type="button"
          tabindex={-1}
          aria-label={plain(copy("agents.switcher.clear_search"))}
          class="flex size-5 items-center justify-center rounded-sm text-muted-foreground hover:bg-pod-hover hover:text-foreground"
          onclick={() => {
            query = "";
            focusInput("end");
          }}
        >
          <Icon name="x" class="size-3.5" />
        </button>
      {/if}
      {#if paletteDestination}
        {#if currentDest}
          <button
            type="button"
            tabindex={-1}
            aria-label={currentDest.label}
            class={cn(
              "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-control border bg-secondary px-2 text-2xs font-medium text-secondary-foreground transition-opacity",
              currentDest.isCustom ? "border-foreground/45" : "border-border",
              !destRelevant && "opacity-45 hover:opacity-90",
            )}
            onclick={() => {
              paletteDestination.clear();
              focusInput("end");
            }}
          >
            {#if currentDest.dotClass}
              <span class={cn("size-1.5 shrink-0 rounded-full", currentDest.dotClass)}></span>
            {/if}
            <span class="max-w-28 truncate">{currentDest.label}</span>
            <Icon name="x" class="size-2.5 text-muted-foreground" />
          </button>
        {:else}
          <button
            type="button"
            tabindex={-1}
            class={cn(
              "inline-flex h-6 shrink-0 items-center rounded-control border border-dashed border-border px-2 text-2xs text-muted-foreground transition-opacity hover:border-foreground/40 hover:text-foreground",
              !destRelevant && "opacity-40 hover:opacity-90",
            )}
            onclick={() => {
              paletteDestination.restore();
              focusInput("end");
            }}
          >
            <Icon name="inbox" class="size-3" />
          </button>
        {/if}
      {/if}
      {#if pendingText}
        <span data-switcher-pending class="shrink-0 text-2xs font-medium text-foreground tabular-nums">
          {pendingText}
        </span>
      {/if}
      <span
        data-switcher-mode-pill
        class={cn(
          "shrink-0 rounded-sm px-1.5 py-0.5 text-3xs font-semibold tracking-wide uppercase",
          vimMode === "insert" ? "surface-pod-active" : "bg-muted text-foreground",
        )}
      >
        <Text text={copy(vimMode === "insert" ? "agents.switcher.mode_insert" : "agents.switcher.mode_normal")} />
      </span>
      <span class="shrink-0 text-2xs text-muted-foreground tabular-nums">{rows.length}</span>
    {/snippet}

    {#each rows as entry, idx (entry.item.key)}
      {#if grouped && (idx === 0 || rows[idx - 1]?.section !== entry.section)}
        <div class="px-2.5 pt-2 pb-1 text-3xs font-medium tracking-wider text-muted-foreground uppercase first:pt-1">
          <Text text={SECTION_COPY[entry.section]} />
        </div>
      {/if}
      {@const disabled = entry.item.kind === "command" && entry.item.enabled === false}
      <button
        type="button"
        role="option"
        aria-selected={idx === selected}
        aria-disabled={disabled}
        tabindex={-1}
        data-index={idx}
        data-switch-key={entry.item.key}
        class={cn(
          "flex w-full items-center gap-2.5 rounded-control px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-pod-hover aria-selected:bg-pod-hover aria-selected:text-foreground",
          disabled && "cursor-not-allowed opacity-45",
        )}
        onpointermove={(event) => onRowPointerMove(event, idx)}
        onclick={(event) => choose(idx, event.shiftKey)}
      >
        <SwitcherRow target={entry.item} positions={entry.positions} isCurrent={entry.item.key === currentKey} />
      </button>
    {:else}
      <p class="px-3 py-6 text-center text-xs text-muted-foreground">
        <Text
          text={query.trim()
            ? copy("agents.switcher.no_match", { query: query.trim() })
            : copy("agents.switcher.empty")}
        />
      </p>
    {/each}

    {#snippet footer()}
      {#if vimMode === "insert"}
        <span class="flex items-center gap-1">
          <Kbd>Ctrl+J</Kbd><Kbd>Ctrl+K</Kbd><Text text={copy("agents.switcher.move")} />
        </span>
        <span class="flex items-center gap-1">
          <Kbd><Icon name="corner-down-left" /></Kbd><Text text={copy("agents.switcher.open")} />
        </span>
        <span class="flex items-center gap-1"><Kbd>Esc</Kbd><Text text={copy("agents.switcher.normal")} /></span>
      {:else}
        <span class="flex items-center gap-1">
          <Kbd>j</Kbd><Kbd>k</Kbd><Kbd>gg</Kbd><Kbd>G</Kbd><Text text={copy("agents.switcher.move")} />
        </span>
        <span class="flex items-center gap-1"><Kbd>/</Kbd><Text text={copy("agents.switcher.search")} /></span>
        <span class="flex items-center gap-1">
          <Kbd><Icon name="corner-down-left" /></Kbd><Kbd>l</Kbd><Text text={copy("agents.switcher.open")} />
        </span>
        <span class="flex items-center gap-1">
          <Kbd>Esc</Kbd><Kbd>q</Kbd><Text text={copy("agents.switcher.close")} />
        </span>
      {/if}
      <span class="ml-auto flex items-center gap-1"><Kbd>Ctrl+Tab</Kbd><Text text={copy("agents.mru.title")} /></span>
    {/snippet}
  </PaletteDialog>
{/if}
