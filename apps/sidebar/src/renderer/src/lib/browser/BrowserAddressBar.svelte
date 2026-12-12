<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Badge, Button, FloatingSurface, Icon, afterFocusLoss, cn } from "@context/ui";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import type { OverlayRect } from "$shared/browser-overlay";
  import type { BrowserHistoryEntry } from "$shared/chrome-import";
  import { copyPlain, draftPlaceholder } from "../copy";
  import type { BrowserStore } from "./browser.svelte";
  import {
    buildOmniboxItems,
    computeInlineCompletion,
    highlightText,
    type InlineCompletion,
    type OmniboxItem,
  } from "./omnibox";

  const {
    store,
    tab,
    visibleTabs,
    onSelectTab,
  }: {
    store: BrowserStore;
    tab?: BrowserTabSummary | null | undefined;
    visibleTabs?: readonly BrowserTabSummary[] | undefined;
    onSelectTab?: ((uid: string) => void) | undefined;
  } = $props();

  let addressEl = $state<HTMLInputElement | null>(null);
  let formEl = $state<HTMLFormElement | null>(null);
  let siteInfoAnchor = $state<HTMLSpanElement | null>(null);
  let draftUrl = $state("");
  let typedPrefix = $state("");
  let editing = $state(false);
  let dropdownOpen = $state(false);
  let selectedIndex = $state(0);
  let dropdownRect = $state<OverlayRect>({ x: 0, y: 0, width: 420, height: 0 });
  let historyResults = $state.raw<readonly BrowserHistoryEntry[]>([]);
  let searchSuggestions = $state.raw<readonly string[]>([]);
  let inlineCompletion = $state<InlineCompletion | null>(null);
  let lastFocusSeq = 0;
  let querySeq = 0;
  let suggestTimer: ReturnType<typeof setTimeout> | null = null;

  const active = $derived(tab !== undefined ? tab : store.activeTab);
  const omniboxTabs = $derived(visibleTabs ?? store.snapshot.tabs);
  const displayUrl = $derived(editing ? draftUrl : (active?.url ?? ""));
  const items = $derived(
    buildOmniboxItems({
      query: typedPrefix,
      tabs: omniboxTabs,
      activeTabUid: active?.uid ?? store.snapshot.activeTabUid,
      history: historyResults,
      searchSuggestions,
    }),
  );

  // invariant-ignore: no-unreasoned-effect -- focuses and selects address bar input on Cmd+L signal
  $effect(() => {
    const seq = store.focusAddressSeq;
    if (seq === lastFocusSeq) return;
    lastFocusSeq = seq;
    addressEl?.focus();
    addressEl?.select();
  });

  function rectOf(el: HTMLElement | null): OverlayRect {
    if (!el) return { x: 256, y: 12, width: 28, height: 28 };
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  }

  function syncDropdownRect(): void {
    if (!formEl) return;
    const r = formEl.getBoundingClientRect();
    dropdownRect = { x: r.left, y: r.bottom + 4, width: Math.max(320, r.width), height: 0 };
  }

  function cancelSuggestTimer(): void {
    if (suggestTimer) {
      clearTimeout(suggestTimer);
      suggestTimer = null;
    }
  }

  function closeDropdown(blur = false): void {
    cancelSuggestTimer();
    dropdownOpen = false;
    inlineCompletion = null;
    if (blur) {
      editing = false;
      addressEl?.blur();
    }
  }

  function handleBlur(event: FocusEvent): void {
    cancelSuggestTimer();
    afterFocusLoss(addressEl, event, () => {
      dropdownOpen = false;
      editing = false;
      inlineCompletion = null;
      // Losing WebContents/OS focus fires blur without clearing document.activeElement;
      // explicitly blur so returning focus to shellView never auto-reopens the omnibox dropdown.
      if (addressEl && document.activeElement === addressEl) {
        addressEl.blur();
      }
    });
  }

  function applyInlineAutofill(typed: string, nextItems: readonly OmniboxItem[]): void {
    const comp = computeInlineCompletion(typed, nextItems);
    inlineCompletion = comp;
    if (!comp || !addressEl || document.activeElement !== addressEl) return;
    draftUrl = comp.fullText;
    requestAnimationFrame(() => {
      if (addressEl && document.activeElement === addressEl && addressEl.value === comp.fullText) {
        addressEl.setSelectionRange(typed.length, comp.fullText.length);
      }
    });
  }

  function refreshSuggestions(typed: string, allowInline: boolean): void {
    const seq = ++querySeq;
    cancelSuggestTimer();
    void store.api.listHistory(typed, 20).then((rows) => {
      if (seq !== querySeq) return;
      historyResults = rows;
      if (allowInline) {
        const nextItems = buildOmniboxItems({
          query: typed,
          tabs: omniboxTabs,
          activeTabUid: store.snapshot.activeTabUid,
          history: rows,
          searchSuggestions,
        });
        applyInlineAutofill(typed, nextItems);
      }
    });
    const clean = typed.trim();
    if (clean.length < 2) {
      searchSuggestions = [];
      return;
    }
    suggestTimer = setTimeout(() => {
      suggestTimer = null;
      void store.api.suggestSearch(clean).then((list) => {
        if (seq === querySeq) searchSuggestions = list;
      });
    }, 120);
  }

  function runItem(item: OmniboxItem, newTab: boolean): void {
    closeDropdown(true);
    if (item.kind === "tab") {
      if (newTab) void store.openTab(item.url);
      else if (onSelectTab) onSelectTab(item.tabUid);
      else store.selectTab(item.tabUid);
      return;
    }
    const target = item.kind === "search" ? item.query : item.url;
    if (newTab) void store.openTab(target);
    else void store.api.navigate(target);
  }

  function submitCurrent(newTab: boolean): void {
    if (inlineCompletion && selectedIndex === 0 && draftUrl === inlineCompletion.fullText) {
      const url = inlineCompletion.url;
      closeDropdown(true);
      if (newTab) void store.openTab(url);
      else void store.api.navigate(url);
      return;
    }
    const chosen = dropdownOpen ? items[selectedIndex] : undefined;
    if (chosen) {
      runItem(chosen, newTab);
      return;
    }
    const target = displayUrl.trim();
    closeDropdown(true);
    if (!target) return;
    if (newTab) void store.openTab(target);
    else void store.api.navigate(target);
  }

  function handleFocus(): void {
    draftUrl = active?.url ?? "";
    typedPrefix = "";
    editing = true;
    inlineCompletion = null;
    selectedIndex = 0;
    syncDropdownRect();
    dropdownOpen = true;
    refreshSuggestions("", false);
    addressEl?.select();
  }

  function handleInput(event: Event): void {
    const inputEv = event as InputEvent;
    const raw = (event.currentTarget as HTMLInputElement).value;
    draftUrl = raw;
    typedPrefix = raw;
    selectedIndex = 0;
    inlineCompletion = null;
    syncDropdownRect();
    dropdownOpen = true;
    const isDelete = inputEv.inputType.startsWith("delete");
    refreshSuggestions(raw, !isDelete);
  }

  function stepSelection(delta: -1 | 1): void {
    if (items.length === 0) return;
    selectedIndex = (selectedIndex + delta + items.length) % items.length;
    inlineCompletion = null;
    const picked = items[selectedIndex];
    if (!picked) return;
    draftUrl = picked.kind === "search" ? picked.query : picked.url;
  }

  function acceptHighlightedIntoInput(): void {
    const picked = items[selectedIndex];
    if (!picked) return;
    const next = picked.kind === "search" ? picked.query : picked.displayUrl;
    draftUrl = next;
    typedPrefix = next;
    inlineCompletion = null;
    refreshSuggestions(next, false);
  }

  function stepDirection(event: KeyboardEvent): -1 | 1 | 0 {
    if (event.key === "ArrowDown" || (event.ctrlKey && event.key === "n")) return 1;
    if (event.key === "ArrowUp" || (event.ctrlKey && event.key === "p")) return -1;
    return 0;
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault();
      return closeDropdown(true);
    }
    if (event.key === "Enter" && event.altKey) {
      event.preventDefault();
      return submitCurrent(true);
    }
    const dir = stepDirection(event);
    if (dir !== 0) {
      event.preventDefault();
      dropdownOpen = true;
      syncDropdownRect();
      return stepSelection(dir);
    }
    if (event.key === "Tab" && dropdownOpen && items.length > 0) {
      event.preventDefault();
      acceptHighlightedIntoInput();
    }
  }
</script>

<form
  bind:this={formEl}
  data-no-drag
  class="flex h-7 min-w-28 flex-1 items-center gap-0.5 rounded-control border border-border bg-muted/40 p-0.5 transition-colors focus-within:border-ring focus-within:bg-background focus-within:ring-2 focus-within:ring-ring/30 dark:bg-input/30"
  onsubmit={(e) => {
    e.preventDefault();
    submitCurrent(false);
  }}
>
  <span bind:this={siteInfoAnchor} class="inline-flex shrink-0">
    <Button
      variant={store.overlay.kind === "site-info" ? "secondary" : "ghost"}
      size="icon-xs"
      tabindex={-1}
      aria-expanded={store.overlay.kind === "site-info"}
      aria-label={copyPlain("browser.header.site_info")}
      class="text-muted-foreground"
      onclick={() => store.openOverlay("site-info", rectOf(siteInfoAnchor))}
    >
      {#if active?.security === "cert-override"}
        <Icon name="shield-alert" class="size-3.5 text-destructive" />
      {:else if active?.security === "insecure"}
        <Icon name="shield-off" class="size-3.5 text-muted-foreground" />
      {:else}
        <Icon name="lock" class="size-3" />
      {/if}
    </Button>
  </span>
  <input
    bind:this={addressEl}
    value={displayUrl}
    type="text"
    spellcheck="false"
    autocomplete="off"
    role="combobox"
    aria-expanded={dropdownOpen && items.length > 0}
    aria-controls="ctx-omnibox-list"
    aria-label={copyPlain("browser.header.address_label")}
    placeholder={copyPlain("browser.header.address_placeholder")}
    class={cn(
      "h-full min-w-0 flex-1 bg-transparent px-1.5 text-xs text-foreground outline-none select-text placeholder:text-muted-foreground",
      draftPlaceholder("browser.header.address_placeholder"),
    )}
    oninput={handleInput}
    onfocus={handleFocus}
    onblur={handleBlur}
    onkeydown={handleKeydown}
  />
  {#if store.urlCopied}
    <Badge variant="secondary" class="mr-0.5">
      <Copy id="browser.header.copied" />
    </Badge>
  {/if}
  {#if active}
    <Button
      variant={active.pinned ? "secondary" : "ghost"}
      size="icon-xs"
      tabindex={-1}
      aria-pressed={active.pinned}
      aria-label={copyPlain(active.pinned ? "browser.header.unpin_url" : "browser.header.pin_url")}
      class={cn("shrink-0", !active.pinned && "text-muted-foreground")}
      onclick={() => void store.api.togglePinTab(active.uid)}
    >
      <Icon name="pin" class="size-3" />
    </Button>
  {/if}
</form>

{#if dropdownOpen && items.length > 0}
  <div
    class="fixed inset-x-0 bottom-0 z-40"
    style={`top: ${Math.max(0, Math.round(dropdownRect.y - 4))}px;`}
    role="presentation"
    data-modal-dialog="true"
    onpointerdown={(e) => {
      if (e.target === e.currentTarget) closeDropdown(true);
    }}
  >
    <FloatingSurface
      kind="popover"
      id="ctx-omnibox-list"
      role="listbox"
      class="fixed flex max-h-96 flex-col gap-0.5 overflow-y-auto p-1.5 select-none"
      style={`left: ${Math.round(dropdownRect.x)}px; top: ${Math.round(dropdownRect.y)}px; width: ${Math.round(dropdownRect.width)}px;`}
      onpointerdown={(e: PointerEvent) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {#each items as item, idx (item.id)}
        {@const selected = idx === selectedIndex}
        <button
          type="button"
          role="option"
          aria-selected={selected}
          class={cn(
            "flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left text-xs transition-colors",
            selected ? "bg-secondary text-foreground" : "text-muted-foreground hover:bg-muted/60",
          )}
          onpointerenter={() => (selectedIndex = idx)}
          onclick={(e) => runItem(item, e.altKey || e.metaKey)}
        >
          {#if item.kind === "search"}
            <Icon name="search" class="size-3.5 shrink-0 text-muted-foreground" />
            <span class="min-w-0 flex-1 truncate text-foreground">
              {#each highlightText(item.query, typedPrefix) as seg, sIdx (`${sIdx}:${seg.text}`)}
                <span class={seg.match ? "font-semibold" : undefined}>{seg.text}</span>
              {/each}
            </span>
            <span class="shrink-0 text-2xs text-muted-foreground">
              <Copy id="browser.omnibox.search_google" />
            </span>
          {:else if item.kind === "go"}
            <Icon name="globe" class="size-3.5 shrink-0 text-muted-foreground" />
            <span class="min-w-0 flex-1 truncate font-medium text-foreground">
              <Copy id="browser.omnibox.go_to" params={{ url: item.displayUrl }} />
            </span>
          {:else}
            <Icon
              name={item.kind === "tab" && item.pinned ? "pin" : item.kind === "tab" ? "globe" : "clock"}
              class="size-3.5 shrink-0 text-muted-foreground"
            />
            <span class="min-w-0 flex-1 truncate text-foreground">
              {#each highlightText(item.title, typedPrefix) as seg, sIdx (`${sIdx}:${seg.text}`)}
                <span class={seg.match ? "font-semibold" : undefined}>{seg.text}</span>
              {/each}
            </span>
            <span class="max-w-52 shrink-0 truncate text-2xs text-muted-foreground">
              {#each highlightText(item.displayUrl, typedPrefix) as seg, sIdx (`${sIdx}:${seg.text}`)}
                <span class={seg.match ? "font-semibold text-foreground" : undefined}>{seg.text}</span>
              {/each}
            </span>
            {#if item.kind === "tab"}
              <Badge variant="outline" size="xs">
                <Copy id={item.pinned ? "browser.omnibox.pinned" : "browser.omnibox.switch_tab"} />
              </Badge>
            {/if}
          {/if}
        </button>
      {/each}
      <div
        class="mt-0.5 flex items-center justify-end border-t border-border/60 px-2 pt-1 text-2xs text-muted-foreground"
      >
        <Copy id="browser.omnibox.new_tab_hint" />
      </div>
    </FloatingSurface>
  </div>
{/if}
