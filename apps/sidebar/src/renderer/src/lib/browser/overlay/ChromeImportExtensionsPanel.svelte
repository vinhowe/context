<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Badge, Button, Icon, cn } from "@context/ui";
  import { copyPlain, draftPlaceholder } from "../../copy";
  import type { ChromeImportController } from "./chrome-import-state.svelte";

  const { ctrl }: { ctrl: ChromeImportController } = $props();

  const items = $derived.by(() => {
    const all = ctrl.preview?.extensions ?? [];
    const q = ctrl.extFilter.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (e) => e.name.toLowerCase().includes(q) || e.description.toLowerCase().includes(q) || e.id.includes(q),
    );
  });
</script>

<div class="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
  <div class="relative min-w-44 flex-1">
    <Icon
      name="search"
      class="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
    />
    <input
      bind:value={ctrl.extFilter}
      type="text"
      aria-label={copyPlain("browser.chrome_import.search_extensions")}
      placeholder={copyPlain("browser.chrome_import.search_extensions")}
      class={cn(
        "h-7 w-full rounded-control border border-border bg-muted/40 pr-2.5 pl-7 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-ring focus:bg-background focus:ring-2 focus:ring-ring/30 dark:bg-input/30",
        draftPlaceholder("browser.chrome_import.search_extensions"),
      )}
    />
  </div>
  <div class="flex items-center gap-1">
    <Button variant="ghost" size="sm" onclick={() => ctrl.selectExtensions("all")}>
      <Copy id="browser.chrome_import.select_all" />
    </Button>
    <Button variant="ghost" size="sm" onclick={() => ctrl.selectExtensions("new")}>
      <Copy id="browser.chrome_import.select_new" />
    </Button>
    <Button variant="ghost" size="sm" onclick={() => ctrl.selectExtensions("none")}>
      <Copy id="browser.chrome_import.select_none" />
    </Button>
  </div>
</div>

<div class="flex items-center justify-between border-b border-border/60 bg-muted/20 px-4 py-1.5">
  <label class="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
    <input type="checkbox" bind:checked={ctrl.copyExtStorage} class="accent-primary" />
    <Copy id="browser.chrome_import.copy_extension_storage" />
  </label>
</div>

<div class="min-h-56 flex-1 overflow-y-auto px-2 py-2">
  {#if (ctrl.preview?.extensions.length ?? 0) === 0}
    <p class="py-12 text-center text-xs text-muted-foreground">
      <Copy id="browser.chrome_import.empty_extensions" />
    </p>
  {:else if items.length === 0}
    <p class="py-12 text-center text-xs text-muted-foreground">
      <Copy id="browser.chrome_import.empty_filter" />
    </p>
  {:else}
    <div class="flex flex-col gap-1">
      {#each items as ext (ext.id)}
        {@const checked = ctrl.selectedExtIds.has(ext.id)}
        <label
          class={cn(
            "flex cursor-pointer items-start gap-2.5 rounded-panel border px-2.5 py-2 transition-colors select-none",
            checked ? "border-border bg-secondary/50" : "border-transparent hover:bg-muted/40",
          )}
        >
          <input
            type="checkbox"
            {checked}
            onchange={() => ctrl.toggleExtension(ext.id)}
            class="mt-0.5 shrink-0 accent-primary"
          />
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="truncate text-xs font-medium text-foreground">{ext.name}</span>
              <span class="text-2xs text-muted-foreground tabular-nums">v{ext.version}</span>
              <Badge variant="outline" size="xs">
                <Copy id="browser.chrome_import.manifest_version" params={{ version: ext.manifestVersion }} />
              </Badge>
              {#if ext.alreadyInstalled}
                <Badge variant="secondary" size="xs">
                  <Copy id="browser.chrome_import.installed_badge" />
                </Badge>
              {/if}
              {#if ext.hasStorage}
                <Badge variant="outline" size="xs" class="text-muted-foreground">
                  <Copy id="browser.chrome_import.storage_badge" />
                </Badge>
              {/if}
            </div>
            {#if ext.description}
              <p class="mt-0.5 line-clamp-1 text-2xs text-muted-foreground">{ext.description}</p>
            {/if}
          </div>
        </label>
      {/each}
    </div>
  {/if}
</div>
