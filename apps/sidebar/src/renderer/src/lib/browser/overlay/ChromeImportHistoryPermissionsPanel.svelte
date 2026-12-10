<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Badge, Button, cn } from "@context/ui";
  import {
    HISTORY_WINDOWS,
    permissionKey,
    type ChromeImportController,
    type HistoryWindowKey,
  } from "./chrome-import-state.svelte";

  const { ctrl, mode }: { ctrl: ChromeImportController; mode: "history" | "permissions" } = $props();

  const perms = $derived(ctrl.preview?.permissions ?? []);

  function windowCount(key: HistoryWindowKey): number {
    const h = ctrl.preview?.history;
    if (!h) return 0;
    if (key === "d7") return h.last7Days;
    if (key === "d30") return h.last30Days;
    if (key === "d90") return h.last90Days;
    return h.totalUrls;
  }
</script>

{#if mode === "history"}
  <div class="flex min-h-56 flex-1 flex-col gap-3 p-4">
    <label class="flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground select-none">
      <input type="checkbox" bind:checked={ctrl.historyEnabled} class="accent-primary" />
      <Copy id="browser.chrome_import.history_enable" />
    </label>

    <div class="grid grid-cols-2 gap-2">
      {#each HISTORY_WINDOWS as win (win.key)}
        {@const count = windowCount(win.key)}
        {@const active = ctrl.historyEnabled && ctrl.historyWindow === win.key}
        <button
          type="button"
          disabled={!ctrl.historyEnabled}
          class={cn(
            "flex items-center justify-between rounded-panel border px-3 py-2.5 text-left transition-colors",
            active ? "border-ring bg-secondary/60 text-foreground" : "border-border bg-background hover:bg-muted/40",
            !ctrl.historyEnabled && "cursor-not-allowed opacity-50",
          )}
          onclick={() => (ctrl.historyWindow = win.key)}
        >
          <span class="text-xs font-medium text-foreground">
            <Copy id="browser.chrome_import.history_window" variant={win.key} />
          </span>
          <span class="text-2xs text-muted-foreground tabular-nums">
            <Copy id="browser.chrome_import.history_urls" params={{ count }} />
          </span>
        </button>
      {/each}
    </div>
  </div>
{:else}
  <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
    <label class="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
      <input type="checkbox" bind:checked={ctrl.overwritePerms} class="accent-primary" />
      <Copy id="browser.chrome_import.permissions_overwrite" />
    </label>
    <div class="flex items-center gap-1">
      <Button variant="ghost" size="sm" onclick={() => ctrl.selectAllPermissions(true)}>
        <Copy id="browser.chrome_import.select_all" />
      </Button>
      <Button variant="ghost" size="sm" onclick={() => ctrl.selectAllPermissions(false)}>
        <Copy id="browser.chrome_import.select_none" />
      </Button>
    </div>
  </div>

  <div class="min-h-56 flex-1 overflow-y-auto px-2 py-2">
    {#if perms.length === 0}
      <p class="py-12 text-center text-xs text-muted-foreground">
        <Copy id="browser.chrome_import.empty_permissions" />
      </p>
    {:else}
      <div class="flex flex-col gap-1">
        {#each perms as item (permissionKey(item))}
          {@const key = permissionKey(item)}
          {@const checked = ctrl.selectedPermKeys.has(key)}
          <label
            class={cn(
              "flex cursor-pointer items-center justify-between gap-2 rounded-panel border px-2.5 py-1.5 text-xs select-none",
              checked ? "border-border bg-secondary/50" : "border-transparent hover:bg-muted/40",
            )}
          >
            <span class="flex min-w-0 items-center gap-2">
              <input
                type="checkbox"
                {checked}
                onchange={() => ctrl.togglePermission(key)}
                class="shrink-0 accent-primary"
              />
              <span class="truncate text-foreground">{item.origin}</span>
            </span>
            <span class="flex shrink-0 items-center gap-1.5">
              <Badge variant="outline" class="px-1.5 py-0 text-2xs">{item.permission}</Badge>
              <Badge variant={item.decision === "allow" ? "secondary" : "outline"} class="px-1.5 py-0 text-2xs">
                <Copy id="browser.chrome_import.permission_decision" variant={item.decision} />
              </Badge>
            </span>
          </label>
        {/each}
      </div>
    {/if}
  </div>
{/if}
