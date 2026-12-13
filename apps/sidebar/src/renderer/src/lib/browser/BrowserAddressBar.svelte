<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Badge, Button, Icon, afterFocusLoss, cn } from "@context/ui";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import type { OverlayRect } from "$shared/browser-overlay";
  import type { BrowserHistoryEntry } from "$shared/chrome-import";
  import { computePaddedOverlayRect, OMNIBOX_SHADOW_INSET, type OmniboxOverlayItem } from "$shared/context-overlay";
  import { onMount } from "svelte";
  import { copyPlain, draftPlaceholder } from "../copy";
  import { useContextOverlayClient } from "../overlay/client";
  import type { BrowserStore } from "./browser.svelte";
  import { buildOmniboxItems, computeInlineCompletion, type InlineCompletion, type OmniboxItem } from "./omnibox";

  const {
    store,
    tab,
    visibleTabs,
    focused = true,
    onSelectTab,
  }: {
    store: BrowserStore;
    tab?: BrowserTabSummary | null | undefined;
    visibleTabs?: readonly BrowserTabSummary[] | undefined;
    focused?: boolean | undefined;
    onSelectTab?: ((uid: string) => void) | undefined;
  } = $props();

  const overlayClient = useContextOverlayClient();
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
  let ownsOmniboxSlot = false;
  let acceptPendingPick = false;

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

  // invariant-ignore: no-unreasoned-effect -- focuses and selects this pane's address bar input on Cmd+L signal
  $effect(() => {
    const seq = store.focusAddressSeq;
    if (seq === lastFocusSeq) return;
    lastFocusSeq = seq;
    if (!focused) return;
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
    acceptPendingPick = true;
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

  function serializeOmniboxItem(item: OmniboxItem): OmniboxOverlayItem {
    if (item.kind === "search") {
      return { id: item.id, kind: "search", title: item.query, displayUrl: "", query: item.query };
    }
    if (item.kind === "go") {
      return { id: item.id, kind: "go", title: item.displayUrl, displayUrl: item.displayUrl };
    }
    if (item.kind === "tab") {
      return {
        id: item.id,
        kind: "tab",
        title: item.title,
        displayUrl: item.displayUrl,
        pinned: item.pinned,
      };
    }
    return { id: item.id, kind: "history", title: item.title, displayUrl: item.displayUrl };
  }

  // invariant-ignore: no-unreasoned-effect -- projects open omnibox suggestions onto Layer 2 (#overlay) without taking keyboard focus away from the address bar input
  $effect(() => {
    if (!overlayClient) return;
    if (!dropdownOpen || items.length === 0) {
      if (ownsOmniboxSlot) {
        ownsOmniboxSlot = false;
        overlayClient.setSlot("omnibox", null);
      }
      return;
    }
    const anchor = dropdownRect;
    const { bounds } = computePaddedOverlayRect(
      {
        x: anchor.x,
        y: anchor.y,
        width: anchor.width,
        height: Math.min(384, Math.max(64, items.length * 32 + 36)),
      },
      OMNIBOX_SHADOW_INSET,
    );
    ownsOmniboxSlot = true;
    overlayClient.setSlot("omnibox", {
      focus: false,
      bounds,
      surface: {
        kind: "omnibox",
        anchor,
        typedPrefix,
        selectedIndex,
        items: items.map(serializeOmniboxItem),
      },
    });
  });

  onMount(() => {
    const stopEvents = overlayClient?.onEvent("omnibox", (event) => {
      if (event.type === "hover") {
        if (ownsOmniboxSlot && event.index >= 0 && event.index < items.length) selectedIndex = event.index;
        return;
      }
      if (!ownsOmniboxSlot && !acceptPendingPick) return;
      acceptPendingPick = false;
      const chosen = items[event.index];
      if (chosen) runItem(chosen, event.newTab);
    });
    return () => {
      cancelSuggestTimer();
      stopEvents?.();
      acceptPendingPick = false;
      if (ownsOmniboxSlot) {
        ownsOmniboxSlot = false;
        overlayClient?.setSlot("omnibox", null);
      }
    };
  });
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
