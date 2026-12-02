<script lang="ts">
  import Trash2 from "@lucide/svelte/icons/trash-2";
  import type { BrowserExtensionLogEntry, ExtensionLogLevel } from "$shared/browser-ipc";

  type LogFilter = "all" | "error" | "warn" | "log";

  const {
    logs,
    selectedId,
    onClear,
  }: {
    logs: readonly BrowserExtensionLogEntry[];
    selectedId: string | null;
    onClear: (extensionId?: string) => void;
  } = $props();

  let filter = $state<LogFilter>("all");
  let scopeAll = $state(false);

  const visibleLogs = $derived.by(() => {
    return logs.filter((entry) => {
      if (!scopeAll && selectedId && entry.extensionId !== selectedId) return false;
      if (filter === "all") return true;
      if (filter === "log") return entry.level === "log" || entry.level === "info";
      return entry.level === filter;
    });
  });

  function formatTime(at: number): string {
    const d = new Date(at);
    return d.toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }

  function sourceLabel(src: BrowserExtensionLogEntry["source"]): string {
    if (src === "service-worker") return "SW";
    if (src === "popup") return "Popup";
    if (src === "load") return "Load";
    return "Page";
  }

  function levelClass(level: ExtensionLogLevel): string {
    if (level === "error") return "text-destructive";
    if (level === "warn") return "text-amber-600 dark:text-amber-400";
    return "text-foreground";
  }

  function shortUrl(url: string): string {
    return url.replace(/^chrome-extension:\/\/[^/]+\//, "");
  }
</script>

<section class="flex min-h-0 flex-1 flex-col border-t border-border">
  <div class="flex flex-wrap items-center gap-1.5 border-b border-border bg-muted/20 px-4 py-2">
    <span class="text-xs font-medium text-foreground">Errors and console</span>
    <div class="ml-2 flex items-center gap-1">
      {#each ["all", "error", "warn", "log"] as const as kind (kind)}
        <button
          type="button"
          class="h-6 rounded-sm px-2 text-2xs transition-colors {filter === kind
            ? 'bg-secondary text-secondary-foreground'
            : 'text-muted-foreground hover:bg-accent hover:text-foreground'}"
          onclick={() => (filter = kind)}
        >
          {kind === "all" ? "All" : kind === "error" ? "Errors" : kind === "warn" ? "Warnings" : "Logs"}
        </button>
      {/each}
    </div>
    {#if selectedId}
      <button
        type="button"
        class="ml-auto h-6 rounded-sm px-2 text-2xs text-muted-foreground hover:bg-accent hover:text-foreground"
        onclick={() => (scopeAll = !scopeAll)}
      >
        {scopeAll ? "Showing all extensions" : "Showing selected"}
      </button>
    {/if}
    <button
      type="button"
      class="flex h-6 items-center gap-1 rounded-sm px-2 text-2xs text-muted-foreground hover:bg-accent hover:text-foreground {selectedId
        ? ''
        : 'ml-auto'}"
      onclick={() => onClear(scopeAll || !selectedId ? undefined : selectedId)}
    >
      <Trash2 class="size-3" />
      <span>Clear</span>
    </button>
  </div>

  <div class="min-h-0 flex-1 overflow-y-auto px-4 py-2">
    {#if visibleLogs.length === 0}
      <p class="py-6 text-xs text-muted-foreground">No console messages or errors recorded yet.</p>
    {:else}
      <div class="flex flex-col divide-y divide-border">
        {#each visibleLogs as entry (entry.id)}
          <div class="flex items-start gap-2 py-1.5 text-xs">
            <span class="shrink-0 font-mono text-2xs text-muted-foreground">{formatTime(entry.at)}</span>
            <span class="shrink-0 rounded bg-muted px-1.5 py-px font-mono text-2xs text-muted-foreground">
              {sourceLabel(entry.source)}
            </span>
            <div class="min-w-0 flex-1">
              <p class="break-words whitespace-pre-wrap {levelClass(entry.level)}">{entry.message}</p>
              {#if entry.sourceUrl}
                <p class="truncate font-mono text-2xs text-muted-foreground">
                  {shortUrl(entry.sourceUrl)}{entry.lineNumber > 0 ? `:${entry.lineNumber}` : ""}
                </p>
              {/if}
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </div>
</section>
