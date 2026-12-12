<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, Icon, cn } from "@context/ui";
  import { onMount } from "svelte";
  import type { BrowserHistoryEntry } from "$shared/chrome-import";
  import { copyPlain, draftPlaceholder } from "../../copy";
  import type { BrowserStore } from "../browser.svelte";
  import { cleanDisplayUrl } from "../omnibox";

  const { store, onClose }: { store: BrowserStore; onClose: () => void } = $props();

  type GroupKey = "today" | "yesterday" | "week" | "older";
  const GROUP_ORDER: readonly GroupKey[] = ["today", "yesterday", "week", "older"];

  let query = $state("");
  let entries = $state.raw<readonly BrowserHistoryEntry[]>([]);
  let searchEl = $state<HTMLInputElement | null>(null);
  let loadSeq = 0;

  async function refresh(q = query): Promise<void> {
    const seq = ++loadSeq;
    const rows = await store.api.listHistory(q, 250);
    if (seq === loadSeq) entries = rows;
  }

  function bucketOf(ts: number, startOfToday: number): GroupKey {
    const dayMs = 86_400_000;
    if (ts >= startOfToday) return "today";
    if (ts >= startOfToday - dayMs) return "yesterday";
    if (ts >= startOfToday - 7 * dayMs) return "week";
    return "older";
  }

  const grouped = $derived.by(() => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const map: Record<GroupKey, BrowserHistoryEntry[]> = { today: [], yesterday: [], week: [], older: [] };
    for (const item of entries) map[bucketOf(item.lastVisitedAt, startOfToday)].push(item);
    return GROUP_ORDER.filter((k) => map[k].length > 0).map((key) => ({ key, items: map[key] }));
  });

  function formatTime(ts: number): string {
    if (!ts) return "";
    const d = new Date(ts);
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }

  function openEntry(url: string): void {
    void store.openTab(url);
    onClose();
  }

  async function removeEntry(url: string): Promise<void> {
    await store.api.deleteHistory(url);
    entries = entries.filter((e) => e.url !== url);
  }

  async function clearRange(windowMs: number): Promise<void> {
    const since = windowMs > 0 ? Date.now() - windowMs : 0;
    await store.api.clearHistory(since);
    await refresh();
  }

  onMount(() => {
    void refresh("");
    requestAnimationFrame(() => searchEl?.focus());
  });
</script>

<div class="flex items-center justify-between gap-3 border-b border-pod-border px-4 py-3 select-none">
  <div class="flex min-w-0 items-center gap-2">
    <Icon name="clock" class="size-4 shrink-0 text-muted-foreground" />
    <h2 class="truncate text-sm font-medium text-foreground">
      <Copy id="browser.history.title" />
    </h2>
  </div>
  <Button variant="ghost" size="icon-sm" aria-label={copyPlain("browser.history.close")} onclick={onClose}>
    <Icon name="x" class="size-3.5" />
  </Button>
</div>

<div class="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2 select-none">
  <div class="relative min-w-48 flex-1">
    <Icon
      name="search"
      class="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
    />
    <input
      bind:this={searchEl}
      value={query}
      type="text"
      aria-label={copyPlain("browser.history.search_placeholder")}
      placeholder={copyPlain("browser.history.search_placeholder")}
      class={cn(
        "h-7 w-full rounded-control border border-border bg-muted/40 pr-2.5 pl-7 text-xs text-foreground outline-none select-text placeholder:text-muted-foreground focus:border-ring focus:bg-background focus:ring-2 focus:ring-ring/30 dark:bg-input/30",
        draftPlaceholder("browser.history.search_placeholder"),
      )}
      oninput={(e) => {
        query = e.currentTarget.value;
        void refresh(query);
      }}
    />
  </div>
  <div class="flex items-center gap-1">
    <Button variant="ghost" size="sm" onclick={() => void clearRange(3_600_000)}>
      <Copy id="browser.history.clear_hour" />
    </Button>
    <Button variant="ghost" size="sm" onclick={() => void clearRange(86_400_000)}>
      <Copy id="browser.history.clear_day" />
    </Button>
    <Button variant="ghost" size="sm" class="text-destructive" onclick={() => void clearRange(0)}>
      <Copy id="browser.history.clear_all" />
    </Button>
  </div>
</div>

<div class="min-h-64 flex-1 overflow-y-auto px-3 py-2 select-none">
  {#if entries.length === 0}
    <p class="py-12 text-center text-xs text-muted-foreground">
      <Copy id={query.trim() ? "browser.history.empty_search" : "browser.history.empty"} />
    </p>
  {:else}
    <div class="flex flex-col gap-3">
      {#each grouped as section (section.key)}
        <div class="flex flex-col gap-0.5">
          <div class="px-2 py-1 text-2xs font-medium text-muted-foreground">
            <Copy id="browser.history.group" variant={section.key} />
          </div>
          {#each section.items as item (item.url)}
            <div class="group flex items-center gap-2 rounded-control px-2 py-1.5 text-xs hover:bg-muted/60">
              <button
                type="button"
                class="flex min-w-0 flex-1 items-center gap-2 text-left"
                onclick={() => openEntry(item.url)}
              >
                <Icon name="globe" class="size-3.5 shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1 truncate font-medium text-foreground">{item.title}</span>
                <span class="max-w-56 shrink-0 truncate text-2xs text-muted-foreground">
                  {cleanDisplayUrl(item.url)}
                </span>
                <span class="shrink-0 text-2xs text-muted-foreground tabular-nums">
                  {formatTime(item.lastVisitedAt)}
                </span>
              </button>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={copyPlain("browser.history.delete")}
                class="opacity-0 transition-opacity group-hover:opacity-100"
                onclick={() => void removeEntry(item.url)}
              >
                <Icon name="x" class="size-3" />
              </Button>
            </div>
          {/each}
        </div>
      {/each}
    </div>
  {/if}
</div>
