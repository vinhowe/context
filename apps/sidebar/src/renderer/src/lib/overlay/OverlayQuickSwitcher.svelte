<script lang="ts">
  // Layer 2 (#overlay) presentation of QuickSwitcher (Cmd+T) backed by QuickSwitcher.svelte in shellView.
  import {
    PaletteDialog,
    QuickSwitcherRow,
    type QuickSwitcherOverlayEvent,
    type QuickSwitcherOverlaySnapshot,
  } from "@context/agents";
  import { Copy } from "@context/dev-review";
  import { Icon, Kbd, cn, watch } from "@context/ui";
  import { onMount } from "svelte";
  import { copyPlain } from "../copy";

  const {
    snapshot,
    onEvent,
  }: {
    snapshot: QuickSwitcherOverlaySnapshot;
    onEvent: (event: QuickSwitcherOverlayEvent) => void;
  } = $props();

  const SECTION_COPY: Readonly<Record<string, string>> = {
    commands: "agents.switcher.section_commands",
    boards: "agents.switcher.section_boards",
    recent: "agents.switcher.section_recent",
    issues: "agents.switcher.section_issues",
    threads: "agents.switcher.section_threads",
    actions: "agents.switcher.section_actions",
  };

  let dialogEl: HTMLElement | undefined = $state();
  let inputEl: HTMLInputElement | undefined = $state();
  let localQuery = $state("");
  let lastQuerySeq = -1;
  let lastFocusSeq = -1;
  let lastPointerX = -1;
  let lastPointerY = -1;
  const isMac = navigator.userAgent.includes("Mac");

  watch(
    () => [snapshot.querySeq, snapshot.query] as const,
    ([seq, query]) => {
      if (seq === lastQuerySeq) return;
      lastQuerySeq = seq;
      localQuery = query;
      if (inputEl && inputEl.value !== query) inputEl.value = query;
    },
  );

  watch(
    () => snapshot.focusRequest,
    (req) => {
      if (req.seq === lastFocusSeq) return;
      lastFocusSeq = req.seq;
      if (req.target === "input") {
        inputEl?.focus();
        if (inputEl) {
          const pos = req.caret === "start" ? 0 : localQuery.length;
          inputEl.setSelectionRange(pos, pos);
        }
      } else {
        inputEl?.blur();
        dialogEl?.focus({ preventScroll: true });
      }
    },
  );

  onMount(() => {
    localQuery = snapshot.query;
    lastQuerySeq = snapshot.querySeq;
    lastFocusSeq = snapshot.focusRequest.seq;
    inputEl?.focus();
  });

  function onRowPointerMove(event: PointerEvent, idx: number): void {
    if (event.clientX === lastPointerX && event.clientY === lastPointerY) return;
    lastPointerX = event.clientX;
    lastPointerY = event.clientY;
    if (snapshot.selected !== idx) onEvent({ type: "hover", index: idx });
  }

  function shouldForwardInsertKey(event: KeyboardEvent): boolean {
    if (event.metaKey || event.ctrlKey || event.altKey) return true;
    if (event.key === "Escape" || event.key === "Enter" || event.key === "ArrowUp" || event.key === "ArrowDown") {
      return true;
    }
    if (
      event.key === "Backspace" &&
      localQuery === "" &&
      snapshot.destination.hasHost &&
      snapshot.destination.current
    ) {
      return true;
    }
    if (
      event.key === "ArrowRight" &&
      snapshot.destination.hasHost &&
      inputEl?.selectionStart === localQuery.length &&
      inputEl.selectionEnd === localQuery.length
    ) {
      return true;
    }
    return false;
  }

  function isToggleCloseChord(event: KeyboardEvent): boolean {
    if (event.repeat || event.altKey || event.shiftKey || event.key.toLowerCase() !== "t") return false;
    return isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  }

  function onWindowKeyDown(event: KeyboardEvent): void {
    if (event.isComposing || event.defaultPrevented) return;
    if (isToggleCloseChord(event)) {
      event.preventDefault();
      event.stopPropagation();
      onEvent({ type: "close" });
      return;
    }
    if (snapshot.vimMode === "insert") {
      if (!shouldForwardInsertKey(event)) {
        const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
        if (document.activeElement !== inputEl && plain) inputEl?.focus();
        return;
      }
      // Allow native clipboard/selection chords inside the text box (Cmd+A/C/V/X/Z).
      if (
        isMac &&
        event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        ["a", "c", "v", "x", "z"].includes(event.key.toLowerCase())
      ) {
        return;
      }
    }
    event.preventDefault();
    event.stopPropagation();
    onEvent({
      type: "keydown",
      key: {
        key: event.key,
        code: event.code,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        repeat: event.repeat,
        selectionStart: inputEl?.selectionStart ?? null,
        selectionEnd: inputEl?.selectionEnd ?? null,
      },
    });
  }
</script>

<svelte:window onkeydown={onWindowKeyDown} />

<PaletteDialog
  onDialogEl={(el: HTMLElement | undefined) => {
    dialogEl = el;
  }}
  selectedIndex={snapshot.selected}
  backdropClass="bg-background/55 pt-[14vh]"
  surfaceClass="max-h-[64vh] w-[min(38rem,92vw)]"
  headerClass="h-10 gap-2.5"
  role="dialog"
  aria-modal="true"
  aria-label={copyPlain("agents.switcher.title")}
  tabindex={-1}
  data-modal-dialog="true"
  data-quick-switcher
  data-switcher-mode={snapshot.vimMode}
  onClose={() => onEvent({ type: "close" })}
>
  {#snippet header()}
    <Icon name="search" class="size-4 shrink-0 text-muted-foreground" />
    <input
      bind:this={inputEl}
      value={localQuery}
      type="text"
      spellcheck="false"
      autocomplete="off"
      placeholder={copyPlain("agents.switcher.placeholder")}
      aria-label={copyPlain("agents.switcher.title")}
      oninput={(e: Event) => {
        const next = (e.currentTarget as HTMLInputElement).value;
        localQuery = next;
        onEvent({ type: "input", value: next });
      }}
      onfocus={() => onEvent({ type: "input-focus" })}
      class={cn(
        "min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-muted-foreground",
        snapshot.vimMode === "normal" ? "text-muted-foreground" : "text-foreground",
      )}
    />
    {#if localQuery}
      <button
        type="button"
        tabindex={-1}
        aria-label={copyPlain("agents.switcher.clear_search")}
        class="flex size-5 items-center justify-center rounded-sm text-muted-foreground hover:bg-pod-hover hover:text-foreground"
        onclick={() => {
          localQuery = "";
          onEvent({ type: "clear-query" });
        }}
      >
        <Icon name="x" class="size-3.5" />
      </button>
    {/if}
    {#if snapshot.destination.hasHost}
      {#if snapshot.destination.current}
        <button
          type="button"
          tabindex={-1}
          aria-label={snapshot.destination.current.label}
          class={cn(
            "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-control border bg-secondary px-2 text-2xs font-medium text-secondary-foreground transition-opacity",
            snapshot.destination.current.isCustom ? "border-foreground/45" : "border-border",
            !snapshot.destination.relevant && "opacity-45 hover:opacity-90",
          )}
          onclick={() => onEvent({ type: "clear-destination" })}
        >
          {#if snapshot.destination.current.dotClass}
            <span class={cn("size-1.5 shrink-0 rounded-full", snapshot.destination.current.dotClass)}></span>
          {/if}
          <span class="max-w-28 truncate">{snapshot.destination.current.label}</span>
          <Icon name="x" class="size-2.5 text-muted-foreground" />
        </button>
      {:else}
        <button
          type="button"
          tabindex={-1}
          class={cn(
            "inline-flex h-6 shrink-0 items-center rounded-control border border-dashed border-border px-2 text-2xs text-muted-foreground transition-opacity hover:border-foreground/40 hover:text-foreground",
            !snapshot.destination.relevant && "opacity-40 hover:opacity-90",
          )}
          onclick={() => onEvent({ type: "restore-destination" })}
        >
          <Icon name="inbox" class="size-3" />
        </button>
      {/if}
    {/if}
    {#if snapshot.pendingText}
      <span data-switcher-pending class="shrink-0 text-2xs font-medium text-foreground tabular-nums">
        {snapshot.pendingText}
      </span>
    {/if}
    <span
      data-switcher-mode-pill
      class={cn(
        "shrink-0 rounded-sm px-1.5 py-0.5 text-3xs font-semibold tracking-wide uppercase",
        snapshot.vimMode === "insert" ? "surface-pod-active" : "bg-muted text-foreground",
      )}
    >
      <Copy id={snapshot.vimMode === "insert" ? "agents.switcher.mode_insert" : "agents.switcher.mode_normal"} />
    </span>
    <span class="shrink-0 text-2xs text-muted-foreground tabular-nums">{snapshot.rows.length}</span>
  {/snippet}

  {#each snapshot.rows as entry, idx (entry.key)}
    {#if snapshot.grouped && (idx === 0 || snapshot.rows[idx - 1]?.section !== entry.section)}
      <div class="px-2.5 pt-2 pb-1 text-3xs font-medium tracking-wider text-muted-foreground uppercase first:pt-1">
        <Copy id={SECTION_COPY[entry.section] ?? "agents.switcher.section_actions"} />
      </div>
    {/if}
    <button
      type="button"
      role="option"
      aria-selected={idx === snapshot.selected}
      aria-disabled={entry.disabled}
      tabindex={-1}
      data-index={idx}
      data-switch-key={entry.key}
      class={cn(
        "flex w-full items-center gap-2.5 rounded-control px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-pod-hover aria-selected:bg-pod-hover aria-selected:text-foreground",
        entry.disabled && "cursor-not-allowed opacity-45",
      )}
      onpointermove={(event) => onRowPointerMove(event, idx)}
      onclick={(event) => onEvent({ type: "choose", index: idx, split: event.shiftKey })}
    >
      <QuickSwitcherRow target={entry.item} positions={entry.positions} isCurrent={entry.key === snapshot.currentKey} />
    </button>
  {:else}
    <p class="px-3 py-6 text-center text-xs text-muted-foreground">
      {#if localQuery.trim()}
        <Copy id="agents.switcher.no_match" params={{ query: localQuery.trim() }} />
      {:else}
        <Copy id="agents.switcher.empty" />
      {/if}
    </p>
  {/each}

  {#snippet footer()}
    {#if snapshot.vimMode === "insert"}
      <span class="flex items-center gap-1">
        <Kbd>Ctrl+J</Kbd><Kbd>Ctrl+K</Kbd><Copy id="agents.switcher.move" />
      </span>
      <span class="flex items-center gap-1">
        <Kbd><Icon name="corner-down-left" /></Kbd><Copy id="agents.switcher.open" />
      </span>
      <span class="flex items-center gap-1"><Kbd>Esc</Kbd><Copy id="agents.switcher.normal" /></span>
    {:else}
      <span class="flex items-center gap-1">
        <Kbd>j</Kbd><Kbd>k</Kbd><Kbd>gg</Kbd><Kbd>G</Kbd><Copy id="agents.switcher.move" />
      </span>
      <span class="flex items-center gap-1"><Kbd>/</Kbd><Copy id="agents.switcher.search" /></span>
      <span class="flex items-center gap-1">
        <Kbd><Icon name="corner-down-left" /></Kbd><Kbd>l</Kbd><Copy id="agents.switcher.open" />
      </span>
      <span class="flex items-center gap-1">
        <Kbd>Esc</Kbd><Kbd>q</Kbd><Copy id="agents.switcher.close" />
      </span>
    {/if}
    <span class="ml-auto flex items-center gap-1"><Kbd>Ctrl+Tab</Kbd><Copy id="agents.mru.title" /></span>
  {/snippet}
</PaletteDialog>
