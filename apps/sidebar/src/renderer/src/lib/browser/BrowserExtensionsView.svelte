<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Badge, Button, cn } from "@context/ui";
  import Puzzle from "@lucide/svelte/icons/puzzle";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import Terminal from "@lucide/svelte/icons/terminal";
  import Trash2 from "@lucide/svelte/icons/trash-2";
  import TriangleAlert from "@lucide/svelte/icons/triangle-alert";
  import type { BrowserExtensionInfo } from "$shared/browser-ipc";
  import { copyPlain } from "../copy";
  import type { BrowserStore } from "./browser.svelte";
  import BrowserExtensionDetail from "./BrowserExtensionDetail.svelte";
  import BrowserExtensionsLogs from "./BrowserExtensionsLogs.svelte";

  const {
    store,
    onOpenBrowser,
  }: {
    store: BrowserStore;
    onOpenBrowser: () => void;
  } = $props();

  let selectedId = $state<string | null>(null);
  let busyId = $state<string | null>(null);

  const extensions = $derived(store.snapshot.extensions);
  const selected = $derived<BrowserExtensionInfo | null>(
    extensions.find((e) => e.id === selectedId) ?? extensions[0] ?? null,
  );

  // invariant-ignore: no-unreasoned-effect -- keeps a valid extension selected when the installed list changes
  $effect(() => {
    if (!selectedId && extensions[0]) selectedId = extensions[0].id;
    else if (selectedId && !extensions.some((e) => e.id === selectedId)) {
      selectedId = extensions[0]?.id ?? null;
    }
  });

  async function runBusy(id: string, fn: () => Promise<unknown>): Promise<void> {
    busyId = id;
    try {
      await fn();
    } finally {
      busyId = null;
    }
  }
</script>

<div class="flex min-h-0 flex-1 flex-col bg-background text-foreground" data-embedded-surface>
  {#if store.actionError}
    <div
      role="alert"
      class="flex items-center justify-between gap-2 border-b border-border bg-destructive/10 px-4 py-2 text-xs text-destructive"
    >
      <span class="min-w-0 truncate">{store.actionError}</span>
      <Button variant="ghost" size="xs" class="text-destructive" onclick={() => (store.actionError = null)}>
        <Copy id="browser.extensions.dismiss" />
      </Button>
    </div>
  {/if}

  {#if extensions.length === 0}
    <div class="grid flex-1 place-items-center p-6 text-center">
      <div class="flex max-w-sm flex-col items-center gap-2">
        <Puzzle class="size-6 text-muted-foreground" />
        <p class="text-sm font-medium text-foreground">
          <Copy id="browser.extensions.empty_title" />
        </p>
        <p class="text-xs text-muted-foreground">
          <Copy id="browser.extensions.empty_body" />
        </p>
      </div>
    </div>
  {:else}
    <div class="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[19rem_minmax(0,1fr)]">
      <aside class="flex min-h-0 flex-col border-b border-border md:border-r md:border-b-0">
        <div
          class="flex items-center justify-between border-b border-border px-3 py-2 text-2xs text-muted-foreground tabular-nums"
        >
          <span><Copy id="browser.extensions.installed_count" params={{ count: extensions.length }} /></span>
          <span class="font-mono">
            <Copy id="browser.extensions.chromium_version" params={{ version: store.snapshot.versions.chrome }} />
          </span>
        </div>
        <div class="min-h-0 flex-1 overflow-y-auto p-2">
          <div class="flex flex-col gap-1.5">
            {#each extensions as ext (ext.id)}
              {@const isSel = selected?.id === ext.id}
              <div
                class={cn(
                  "flex flex-col gap-2 rounded-panel border p-2.5 text-left transition-colors",
                  isSel ? "border-ring bg-secondary/70" : "border-border bg-card hover:bg-accent/40",
                )}
              >
                <button
                  type="button"
                  aria-current={isSel ? "true" : undefined}
                  class="flex w-full items-start justify-between gap-2 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
                  onclick={() => (selectedId = ext.id)}
                >
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-1.5">
                      <span
                        class={cn(
                          "size-2 shrink-0 rounded-full",
                          ext.serviceWorker.status === "running" ? "bg-primary" : "bg-muted-foreground/35",
                        )}
                      ></span>
                      <span class="truncate text-xs font-medium text-foreground">{ext.name}</span>
                    </div>
                    <div class="mt-1.5 flex flex-wrap items-center gap-1">
                      <Badge variant="secondary" class="font-mono text-muted-foreground">v{ext.version}</Badge>
                      <Badge variant="secondary" class="text-muted-foreground">
                        <Copy
                          id={ext.source === "unpacked"
                            ? "browser.extensions.source_unpacked"
                            : "browser.extensions.source_store"}
                        />
                      </Badge>
                      <Badge variant="secondary" class="text-muted-foreground tabular-nums">
                        <Copy id="browser.extensions.manifest_version" params={{ version: ext.manifestVersion }} />
                      </Badge>
                      {#if ext.errorCount > 0}
                        <Badge variant="destructive" class="tabular-nums">
                          <Copy id="browser.extensions.error_count" params={{ count: ext.errorCount }} />
                        </Badge>
                      {/if}
                      {#if ext.warningCount > 0}
                        <Badge variant="outline" class="tabular-nums">
                          <TriangleAlert />
                          <Copy id="browser.extensions.warning_count" params={{ count: ext.warningCount }} />
                        </Badge>
                      {/if}
                    </div>
                  </div>
                </button>
                <div class="flex items-center gap-1">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busyId === ext.id}
                    onclick={() => void runBusy(ext.id, () => store.reloadExtension(ext.id))}
                  >
                    <RefreshCw />
                    <Copy id="browser.extensions.reload" />
                  </Button>
                  <Button variant="outline" size="sm" onclick={() => void store.inspectServiceWorker(ext.id)}>
                    <Terminal />
                    <Copy id="browser.extensions.inspect_sw_short" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={copyPlain("browser.extensions.remove")}
                    disabled={busyId === ext.id}
                    class="ml-auto text-muted-foreground hover:text-destructive"
                    onclick={() => void runBusy(ext.id, () => store.removeExtension(ext.id))}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </div>
            {/each}
          </div>
        </div>
      </aside>

      <div class="flex min-h-0 flex-col">
        {#if selected}
          <BrowserExtensionDetail {store} {selected} busy={busyId === selected.id} {runBusy} {onOpenBrowser} />
          <BrowserExtensionsLogs
            logs={store.snapshot.extensionLogs}
            selectedId={selected.id}
            onClear={(id?: string) => store.clearLogs(id)}
          />
        {/if}
      </div>
    </div>
  {/if}
</div>
