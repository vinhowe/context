<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Badge, Button, cn } from "@context/ui";
  import Trash2 from "@lucide/svelte/icons/trash-2";
  import TriangleAlert from "@lucide/svelte/icons/triangle-alert";
  import type { BrowserExtensionLogEntry, ExtensionLogLevel } from "$shared/browser-ipc";

  type LogFilter = "all" | "error" | "warn" | "log";
  const FILTERS: readonly LogFilter[] = ["all", "error", "warn", "log"];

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

  const visibleLogs = $derived(
    logs.filter((entry) => {
      if (!scopeAll && selectedId && entry.extensionId !== selectedId) return false;
      if (filter === "all") return true;
      if (filter === "log") return entry.level === "log" || entry.level === "info";
      return entry.level === filter;
    }),
  );

  function formatTime(at: number): string {
    const d = new Date(at);
    return d.toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }

  function levelClass(level: ExtensionLogLevel): string {
    if (level === "error") return "text-destructive";
    if (level === "warn") return "font-medium text-foreground";
    return "text-foreground";
  }

  function shortUrl(url: string): string {
    return url.replace(/^chrome-extension:\/\/[^/]+\//, "");
  }
</script>

<section class="flex min-h-0 flex-1 flex-col border-t border-border">
  <div class="flex flex-wrap items-center gap-1.5 border-b border-border bg-muted/20 px-4 py-2">
    <span class="text-xs font-medium text-foreground">
      <Copy id="browser.extensions.logs_title" />
    </span>
    <div class="ml-2 flex items-center gap-1">
      {#each FILTERS as kind (kind)}
        <Button
          variant={filter === kind ? "secondary" : "ghost"}
          size="sm"
          aria-pressed={filter === kind}
          class={cn(filter !== kind && "text-muted-foreground")}
          onclick={() => (filter = kind)}
        >
          <Copy id="browser.extensions.logs_filter" variant={kind} />
        </Button>
      {/each}
    </div>
    {#if selectedId}
      <Button variant="ghost" size="sm" class="ml-auto text-muted-foreground" onclick={() => (scopeAll = !scopeAll)}>
        <Copy id={scopeAll ? "browser.extensions.logs_scope_all" : "browser.extensions.logs_scope_selected"} />
      </Button>
    {/if}
    <Button
      variant="ghost"
      size="sm"
      class={cn("text-muted-foreground", !selectedId && "ml-auto")}
      onclick={() => onClear(scopeAll || !selectedId ? undefined : selectedId)}
    >
      <Trash2 />
      <Copy id="browser.extensions.logs_clear" />
    </Button>
  </div>

  <div class="min-h-0 flex-1 overflow-y-auto px-4 py-2">
    {#if visibleLogs.length === 0}
      <p class="py-6 text-xs text-muted-foreground">
        <Copy id="browser.extensions.logs_empty" />
      </p>
    {:else}
      <div class="flex flex-col divide-y divide-border">
        {#each visibleLogs as entry (entry.id)}
          <div class="flex items-start gap-2 py-1.5 text-xs">
            <span class="mt-0.5 shrink-0 text-2xs text-muted-foreground tabular-nums">{formatTime(entry.at)}</span>
            <Badge variant="secondary" class="shrink-0 text-muted-foreground">
              <Copy id="browser.extensions.logs_source" variant={entry.source} />
            </Badge>
            <div class="min-w-0 flex-1">
              <p class={cn("flex items-start gap-1.5 break-words whitespace-pre-wrap", levelClass(entry.level))}>
                {#if entry.level === "warn"}
                  <TriangleAlert class="mt-0.5 size-3 shrink-0 text-muted-foreground" />
                {/if}
                <span class="min-w-0 flex-1">{entry.message}</span>
              </p>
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
