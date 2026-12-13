<script lang="ts">
  import { untrack } from "svelte";
  import { Copy } from "@context/dev-review";
  import { Badge, Button, Icon, Kbd, cn } from "@context/ui";
  import { normalizeBrowserUrl } from "$shared/browser-url";
  import type { BrowserHistoryEntry } from "$shared/chrome-import";
  import { highlightText, type InlineCompletion } from "../browser/omnibox";
  import { copyPlain, draftPlaceholder } from "../copy";
  import { buildPanePickerModel, type PanePickerChoice } from "./pane-picker-model";
  import { getWorkspaceTerminalLaunchPlan } from "./terminal-actions";
  import { useWorkspaceController } from "./workspace-controller.svelte";

  const {
    paneId,
    focused = true,
    canClose,
    onCancel,
  }: {
    paneId: string;
    focused?: boolean | undefined;
    canClose: boolean;
    onCancel: () => void;
  } = $props();

  const ctrl = useWorkspaceController();

  let draftQuery = $state("");
  let typedPrefix = $state("");
  let selectedIndex = $state(0);
  let showTerminalTargets = $state(false);
  let inputEl = $state<HTMLInputElement | null>(null);
  let historyResults = $state.raw<readonly BrowserHistoryEntry[]>([]);
  let searchSuggestions = $state.raw<readonly string[]>([]);
  let inlineCompletion = $state<InlineCompletion | null>(null);
  let querySeq = 0;
  let suggestTimer: ReturnType<typeof setTimeout> | null = null;

  const terminalPlan = $derived(
    getWorkspaceTerminalLaunchPlan({
      task: ctrl.timeline.activeTask,
      layout: ctrl.timeline.activeLayout,
      paneId,
      agentThreads: ctrl.agentThreads,
      terminals: ctrl.terminals,
    }),
  );
  const defTarget = $derived(terminalPlan.defaultTarget);

  function cancelSuggestTimer(): void {
    if (!suggestTimer) return;
    clearTimeout(suggestTimer);
    suggestTimer = null;
  }

  function applyInlineAutofill(typed: string, comp: InlineCompletion | null): void {
    inlineCompletion = comp;
    if (!comp || !inputEl || document.activeElement !== inputEl) return;
    draftQuery = comp.fullText;
    requestAnimationFrame(() => {
      if (inputEl && document.activeElement === inputEl && inputEl.value === comp.fullText) {
        inputEl.setSelectionRange(typed.length, comp.fullText.length);
      }
    });
  }

  function buildPickerModel(query: string, history: readonly BrowserHistoryEntry[]) {
    return buildPanePickerModel({
      query,
      activeTask: ctrl.timeline.activeTask,
      liveTabs: ctrl.liveTabs,
      agentThreads: ctrl.agentThreads,
      canvasBoards: ctrl.canvasBoards,
      outlinerThreads: ctrl.outlinerThreads,
      terminals: ctrl.terminals,
      terminalTargets: terminalPlan.targets,
      history,
      searchSuggestions,
    });
  }

  function refreshOmnibox(typed: string, allowInline: boolean): void {
    const seq = ++querySeq;
    cancelSuggestTimer();
    void ctrl.browserStore.api.listHistory(typed, 20).then((rows) => {
      if (seq !== querySeq) return;
      historyResults = rows;
      if (allowInline) applyInlineAutofill(typed, buildPickerModel(typed, rows).inlineCompletion);
    });
    const clean = typed.trim();
    if (clean.length < 2) {
      searchSuggestions = [];
      return;
    }
    suggestTimer = setTimeout(() => {
      suggestTimer = null;
      void ctrl.browserStore.api.suggestSearch(clean).then((list) => {
        if (seq === querySeq) searchSuggestions = list;
      });
    }, 120);
  }

  // invariant-ignore: no-unreasoned-effect -- seeds top history on mount; clears pending suggest timer on unmount
  $effect(() => {
    untrack(() => refreshOmnibox("", false));
    return () => cancelSuggestTimer();
  });

  // invariant-ignore: no-unreasoned-effect -- focuses the omnibox input only when this picker pane is focused
  $effect(() => {
    if (!focused) return;
    const raf = requestAnimationFrame(() => inputEl?.focus());
    return () => cancelAnimationFrame(raf);
  });

  const model = $derived(buildPickerModel(typedPrefix, historyResults));
  const filtered = $derived(model.choices);
  const clampedIndex = $derived(filtered.length === 0 ? 0 : Math.min(selectedIndex, filtered.length - 1));

  function stepSelection(delta: -1 | 1): void {
    if (filtered.length === 0) return;
    selectedIndex = (clampedIndex + delta + filtered.length) % filtered.length;
    inlineCompletion = null;
  }

  function runChoice(choice: PanePickerChoice, split = false): void {
    cancelSuggestTimer();
    if (choice.kind === "surface") {
      ctrl.pickSurfaceForPane(paneId, choice.surface, choice.title, split);
      return;
    }
    if (choice.kind === "create-terminal") {
      void ctrl.createTerminalForPane(paneId, choice.target);
      return;
    }
    const target = choice.kind === "search" ? normalizeBrowserUrl(choice.query) : choice.url;
    ctrl.openNewBrowserTab(target, paneId, split);
  }

  function submitCurrent(split: boolean): void {
    if (inlineCompletion && clampedIndex === 0 && draftQuery === inlineCompletion.fullText) {
      cancelSuggestTimer();
      ctrl.openNewBrowserTab(inlineCompletion.url, paneId, split);
      return;
    }
    const chosen = filtered[clampedIndex];
    if (chosen) {
      runChoice(chosen, split);
      return;
    }
    const trimmed = draftQuery.trim();
    if (trimmed) ctrl.openNewBrowserTab(normalizeBrowserUrl(trimmed), paneId, split);
  }

  function handleInput(event: Event): void {
    const inputEv = event as InputEvent;
    const raw = (event.currentTarget as HTMLInputElement).value;
    draftQuery = raw;
    typedPrefix = raw;
    selectedIndex = 0;
    inlineCompletion = null;
    refreshOmnibox(raw, !inputEv.inputType.startsWith("delete"));
  }

  function acceptHighlighted(): void {
    const next = filtered[clampedIndex]?.acceptText;
    if (!next) return;
    draftQuery = next;
    typedPrefix = next;
    inlineCompletion = null;
    refreshOmnibox(next, false);
  }

  function moveDelta(event: KeyboardEvent): -1 | 0 | 1 {
    const lower = event.key.toLowerCase();
    if (event.key === "ArrowDown" || (event.ctrlKey && (lower === "j" || lower === "n"))) return 1;
    if (event.key === "ArrowUp" || (event.ctrlKey && (lower === "k" || lower === "p"))) return -1;
    return 0;
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
    }
    const delta = moveDelta(event);
    if (delta !== 0) {
      event.preventDefault();
      return stepSelection(delta);
    }
    if (event.key === "Tab" && filtered.length > 0) {
      event.preventDefault();
      return acceptHighlighted();
    }
    if (event.key === "Enter") {
      event.preventDefault();
      submitCurrent(event.shiftKey);
    }
  }

  export function focus(): void {
    inputEl?.focus();
  }

  function createTitle(fallback: string): string {
    const trimmed = typedPrefix.trim();
    return trimmed.length > 0 ? trimmed : (ctrl.timeline.activeTask?.name ?? fallback);
  }
</script>

<div class="flex min-h-0 flex-1 flex-col items-center justify-start overflow-hidden bg-background p-4 pt-8">
  <div class="flex min-h-0 w-full max-w-md flex-col gap-2.5">
    <div class="flex items-center justify-between gap-2">
      <span class="text-xs font-medium text-foreground">
        <Copy id="browser.multiplex.pick_surface_title" />
      </span>
      {#if canClose}
        <Button
          variant="ghost"
          size="icon-xs"
          onclick={onCancel}
          aria-label={copyPlain("browser.multiplex.close_pane")}
        >
          <Icon name="x" class="size-3.5" />
        </Button>
      {/if}
    </div>

    <div class="flex flex-wrap items-center gap-1.5">
      <Button
        variant="outline"
        size="sm"
        class="h-6 px-2 text-2xs"
        onclick={() =>
          ctrl.openNewBrowserTab(typedPrefix.trim() ? normalizeBrowserUrl(typedPrefix.trim()) : undefined, paneId)}
      >
        <Icon name="globe" class="size-3" />
        <span><Copy id="browser.multiplex.new_tab" /></span>
      </Button>
      <Button
        variant="outline"
        size="sm"
        class="h-6 px-2 text-2xs"
        onclick={() => void ctrl.createOutlinerForPane(paneId, createTitle("Workspace notes"))}
      >
        <Icon name="list-tree" class="size-3" />
        <span><Copy id="browser.multiplex.new_outliner" /></span>
      </Button>
      <Button
        variant="outline"
        size="sm"
        class="h-6 px-2 text-2xs"
        onclick={() => void ctrl.createCanvasForPane(paneId, createTitle("Workspace board"))}
      >
        <Icon name="pen" class="size-3" />
        <span><Copy id="browser.multiplex.new_canvas" /></span>
      </Button>
      <div class="inline-flex max-w-full items-center gap-0.5">
        <Button
          variant="outline"
          size="sm"
          class="h-6 max-w-52 px-2 text-2xs"
          onclick={() => void ctrl.createTerminalForPane(paneId, defTarget ?? undefined)}
        >
          <Icon name="terminal" class="size-3 shrink-0" />
          <span class="shrink-0"><Copy id="browser.multiplex.new_terminal" /></span>
          {#if defTarget}
            <span class="min-w-0 truncate font-normal text-muted-foreground">{defTarget.shortLabel}</span>
          {/if}
        </Button>
        {#if terminalPlan.targets.length > 1}
          <Button
            variant={showTerminalTargets ? "secondary" : "outline"}
            size="icon-xs"
            class="h-6 w-6"
            aria-label={copyPlain("browser.multiplex.choose_terminal_target")}
            aria-expanded={showTerminalTargets}
            onclick={() => (showTerminalTargets = !showTerminalTargets)}
          >
            <Icon name={showTerminalTargets ? "chevron-up" : "chevron-down"} class="size-3" />
          </Button>
        {/if}
      </div>
    </div>

    {#if showTerminalTargets && terminalPlan.targets.length > 1}
      <div class="flex flex-col gap-0.5 rounded-control border border-border/70 bg-surface p-1">
        {#each terminalPlan.targets as target, idx (target.key)}
          <button
            type="button"
            tabindex={-1}
            class="flex w-full items-center gap-2 rounded-control px-2 py-1 text-left text-xs transition-colors hover:bg-accent"
            onclick={() => {
              showTerminalTargets = false;
              void ctrl.createTerminalForPane(paneId, target);
            }}
          >
            <Icon name={target.kind === "agent" ? "bot" : "terminal"} class="size-3 shrink-0 text-muted-foreground" />
            <span class="min-w-0 flex-1 truncate font-medium text-foreground">
              {target.kind === "machine" ? target.machineLabel : target.sourceLabel}
            </span>
            <span class="max-w-44 shrink-0 truncate text-2xs text-muted-foreground">{target.detail}</span>
            {#if idx === 0}
              <span class="shrink-0 rounded-control bg-secondary px-1.5 py-0.5 text-3xs text-secondary-foreground">
                <Copy id="browser.multiplex.default_target" />
              </span>
            {/if}
          </button>
        {/each}
      </div>
    {/if}

    <div
      class="flex items-center gap-1.5 rounded-control border border-border bg-surface px-2.5 transition-colors focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30"
    >
      <Icon name="search" class="size-3.5 shrink-0 text-muted-foreground" />
      <input
        bind:this={inputEl}
        value={draftQuery}
        type="text"
        spellcheck="false"
        autocomplete="off"
        role="combobox"
        aria-expanded={filtered.length > 0}
        aria-controls="ctx-pane-picker-list"
        placeholder={copyPlain("browser.multiplex.pick_surface_placeholder")}
        class={cn(
          "h-8 min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground",
          draftPlaceholder("browser.multiplex.pick_surface_placeholder"),
        )}
        oninput={handleInput}
        onkeydown={handleKeydown}
      />
      <Kbd>Esc</Kbd>
    </div>

    <div
      id="ctx-pane-picker-list"
      role="listbox"
      class="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto rounded-control border border-border/70 p-1"
    >
      {#if filtered.length === 0}
        <p class="px-3 py-6 text-center text-xs text-muted-foreground">
          <Copy id="browser.multiplex.no_matching_surfaces" />
        </p>
      {:else}
        {#each filtered as choice, idx (choice.key)}
          <button
            type="button"
            role="option"
            aria-selected={idx === clampedIndex}
            tabindex={-1}
            class={cn(
              "flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left text-xs transition-colors",
              idx === clampedIndex ? "bg-accent text-accent-foreground" : "hover:bg-accent/50",
            )}
            onpointermove={() => (selectedIndex = idx)}
            onclick={(e: MouseEvent) => runChoice(choice, e.shiftKey)}
          >
            <Icon name={choice.icon} class="size-3.5 shrink-0 text-muted-foreground" />
            <span class="flex min-w-0 flex-1 flex-col">
              {#if choice.kind === "url" && choice.isGo}
                <span class="truncate font-medium">
                  <Copy id="browser.omnibox.go_to" params={{ url: choice.title }} />
                </span>
              {:else}
                <span class="truncate font-medium">
                  {#each highlightText(choice.title, typedPrefix) as seg, sIdx (`${sIdx}:${seg.text}`)}
                    <span class={seg.match ? "font-semibold" : undefined}>{seg.text}</span>
                  {/each}
                </span>
              {/if}
              <span class="truncate text-2xs text-muted-foreground">
                {#each highlightText(choice.subtitle, typedPrefix) as seg, sIdx (`${sIdx}:${seg.text}`)}
                  <span class={seg.match ? "font-semibold text-foreground" : undefined}>{seg.text}</span>
                {/each}
              </span>
            </span>
            {#if choice.kind === "surface" && choice.inWorkspace}
              <span class="shrink-0 rounded-control bg-secondary px-1.5 py-0.5 text-3xs text-secondary-foreground">
                <Copy id="browser.multiplex.in_workspace" />
              </span>
            {:else if choice.kind === "create-terminal" && choice.isDefault}
              <span class="shrink-0 rounded-control bg-secondary px-1.5 py-0.5 text-3xs text-secondary-foreground">
                <Copy id="browser.multiplex.default_target" />
              </span>
            {:else if choice.kind === "surface" && choice.badge}
              <Badge variant="outline" size="xs">
                <Copy id={choice.badge === "pinned" ? "browser.omnibox.pinned" : "browser.omnibox.switch_tab"} />
              </Badge>
            {:else if choice.kind === "search"}
              <span class="shrink-0 text-2xs text-muted-foreground">
                <Copy id="browser.omnibox.search_google" />
              </span>
            {/if}
          </button>
        {/each}
      {/if}
    </div>
    <div class="flex items-center gap-3 px-1 text-3xs text-muted-foreground">
      <span class="flex items-center gap-1">
        <Kbd>Enter</Kbd>
        <Copy id="browser.multiplex.open_action" />
      </span>
      <span class="flex items-center gap-1">
        <Kbd>Shift+Enter</Kbd>
        <Copy id="browser.multiplex.split_action" />
      </span>
    </div>
  </div>
</div>
