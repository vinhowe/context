<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, Icon, cn } from "@context/ui";
  import { copyPlain, draftPlaceholder } from "../../copy";
  import type { ChromeImportController } from "./chrome-import-state.svelte";

  const { ctrl }: { ctrl: ChromeImportController } = $props();

  const visibleDomains = $derived.by(() => {
    const all = ctrl.preview?.cookies ?? [];
    const q = ctrl.cookieFilter.trim().toLowerCase();
    if (!q) return all;
    return all.filter((d) => d.domain.includes(q) || d.hosts.some((h) => h.toLowerCase().includes(q)));
  });

  const visibleKeys = $derived(visibleDomains.map((d) => d.domain));
</script>

<div class="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
  <div class="relative min-w-44 flex-1">
    <Icon
      name="search"
      class="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
    />
    <input
      bind:value={ctrl.cookieFilter}
      type="text"
      aria-label={copyPlain("browser.chrome_import.search_cookies")}
      placeholder={copyPlain("browser.chrome_import.search_cookies")}
      class={cn(
        "h-7 w-full rounded-control border border-border bg-muted/40 pr-2.5 pl-7 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-ring focus:bg-background focus:ring-2 focus:ring-ring/30 dark:bg-input/30",
        draftPlaceholder("browser.chrome_import.search_cookies"),
      )}
    />
  </div>
  <div class="flex items-center gap-1">
    <Button variant="ghost" size="sm" onclick={() => ctrl.selectCookieDomains("all", visibleKeys)}>
      <Copy id="browser.chrome_import.select_all" />
    </Button>
    <Button variant="ghost" size="sm" onclick={() => ctrl.selectCookieDomains("none", visibleKeys)}>
      <Copy id="browser.chrome_import.select_none" />
    </Button>
  </div>
</div>

<div class="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/20 px-4 py-1.5">
  <div class="flex items-center gap-1">
    <Button
      variant={ctrl.cookieConflict === "skip" ? "secondary" : "ghost"}
      size="sm"
      onclick={() => (ctrl.cookieConflict = "skip")}
    >
      <Copy id="browser.chrome_import.cookie_conflict_skip" />
    </Button>
    <Button
      variant={ctrl.cookieConflict === "overwrite" ? "secondary" : "ghost"}
      size="sm"
      onclick={() => (ctrl.cookieConflict = "overwrite")}
    >
      <Copy id="browser.chrome_import.cookie_conflict_overwrite" />
    </Button>
  </div>
  <div class="flex items-center gap-1.5 text-2xs text-muted-foreground">
    <Icon name="info" class="size-3 shrink-0" />
    <span><Copy id="browser.chrome_import.cookie_keychain_note" /></span>
  </div>
</div>

<div class="min-h-56 flex-1 overflow-y-auto px-2 py-2">
  {#if (ctrl.preview?.cookies.length ?? 0) === 0}
    <p class="py-12 text-center text-xs text-muted-foreground">
      <Copy id="browser.chrome_import.empty_cookies" />
    </p>
  {:else if visibleDomains.length === 0}
    <p class="py-12 text-center text-xs text-muted-foreground">
      <Copy id="browser.chrome_import.empty_filter" />
    </p>
  {:else}
    <div class="grid grid-cols-2 gap-1">
      {#each visibleDomains as item (item.domain)}
        {@const checked = ctrl.selectedCookieDomains.has(item.domain)}
        <label
          class={cn(
            "flex cursor-pointer items-center justify-between gap-2 rounded-panel border px-2.5 py-1.5 transition-colors select-none",
            checked ? "border-border bg-secondary/50" : "border-transparent hover:bg-muted/40",
          )}
        >
          <span class="flex min-w-0 items-center gap-2">
            <input
              type="checkbox"
              {checked}
              onchange={() => ctrl.toggleCookieDomain(item.domain)}
              class="shrink-0 accent-primary"
            />
            <span class="truncate text-xs text-foreground">{item.domain}</span>
          </span>
          <span class="shrink-0 text-2xs text-muted-foreground tabular-nums">
            <Copy id="browser.chrome_import.cookie_count" params={{ count: item.cookieCount }} />
          </span>
        </label>
      {/each}
    </div>
  {/if}
</div>
