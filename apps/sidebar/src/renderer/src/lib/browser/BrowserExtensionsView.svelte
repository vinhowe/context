<script lang="ts">
  import Copy from "@lucide/svelte/icons/copy";
  import Eye from "@lucide/svelte/icons/eye";
  import ExternalLink from "@lucide/svelte/icons/external-link";
  import FolderOpen from "@lucide/svelte/icons/folder-open";
  import Play from "@lucide/svelte/icons/play";
  import Power from "@lucide/svelte/icons/power";
  import Puzzle from "@lucide/svelte/icons/puzzle";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import Settings from "@lucide/svelte/icons/settings";
  import Terminal from "@lucide/svelte/icons/terminal";
  import Trash2 from "@lucide/svelte/icons/trash-2";
  import type { BrowserExtensionInfo } from "$shared/browser-ipc";
  import type { BrowserStore } from "./browser.svelte";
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
  let copiedId = $state<string | null>(null);

  const extensions = $derived(store.snapshot.extensions);
  const selected = $derived<BrowserExtensionInfo | null>(
    extensions.find((e) => e.id === selectedId) ?? extensions[0] ?? null,
  );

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

  function copyId(id: string): void {
    window.sidebar.copy(id);
    copiedId = id;
    setTimeout(() => {
      if (copiedId === id) copiedId = null;
    }, 1200);
  }
</script>

<div class="flex min-h-0 flex-1 flex-col bg-background text-foreground" data-embedded-surface>
  {#if store.actionError}
    <div
      class="flex items-center justify-between border-b border-border bg-destructive/10 px-4 py-2 text-xs text-destructive"
    >
      <span>{store.actionError}</span>
      <button type="button" class="text-2xs underline" onclick={() => (store.actionError = null)}>Dismiss</button>
    </div>
  {/if}

  {#if extensions.length === 0}
    <div class="grid flex-1 place-items-center p-6 text-center">
      <div class="flex max-w-sm flex-col items-center gap-2">
        <Puzzle class="size-6 text-muted-foreground" />
        <p class="text-sm font-medium text-foreground">No extensions loaded</p>
        <p class="text-xs text-muted-foreground">
          Load an unpacked folder containing manifest.json, or install from the Chrome Web Store.
        </p>
      </div>
    </div>
  {:else}
    <div class="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[19rem_minmax(0,1fr)]">
      <aside class="flex min-h-0 flex-col border-b border-border md:border-r md:border-b-0">
        <div class="flex items-center justify-between border-b border-border px-3 py-2 text-2xs text-muted-foreground">
          <span>{extensions.length} installed</span>
          <span class="font-mono">Chromium {store.snapshot.versions.chrome}</span>
        </div>
        <div class="min-h-0 flex-1 overflow-y-auto p-2">
          <div class="flex flex-col gap-1">
            {#each extensions as ext (ext.id)}
              {@const isSel = selected?.id === ext.id}
              <div
                class="flex flex-col gap-1.5 rounded-md border p-2.5 text-left transition-colors {isSel
                  ? 'border-ring bg-secondary/70'
                  : 'border-border bg-card hover:bg-accent/50'}"
              >
                <button
                  type="button"
                  class="flex w-full items-start justify-between gap-2 text-left"
                  onclick={() => (selectedId = ext.id)}
                >
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-1.5">
                      <span
                        class="size-2 shrink-0 rounded-full {ext.serviceWorker.status === 'running'
                          ? 'bg-emerald-500'
                          : 'bg-muted-foreground/40'}"
                        title={`Service worker: ${ext.serviceWorker.status}`}
                      ></span>
                      <span class="truncate text-xs font-medium text-foreground">{ext.name}</span>
                    </div>
                    <div class="mt-0.5 flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
                      <span class="font-mono">v{ext.version}</span>
                      <span class="rounded bg-muted px-1 py-px">
                        {ext.source === "unpacked" ? "Unpacked" : "Store"}
                      </span>
                      <span class="rounded bg-muted px-1 py-px">MV{ext.manifestVersion}</span>
                      {#if ext.errorCount > 0}
                        <span class="rounded bg-destructive/15 px-1 py-px font-mono text-destructive">
                          {ext.errorCount} err
                        </span>
                      {/if}
                      {#if ext.warningCount > 0}
                        <span class="rounded bg-amber-500/15 px-1 py-px font-mono text-amber-600 dark:text-amber-400">
                          {ext.warningCount} warn
                        </span>
                      {/if}
                    </div>
                  </div>
                </button>
                <div class="flex items-center gap-1 pt-0.5">
                  <button
                    type="button"
                    disabled={busyId === ext.id}
                    class="flex h-6 items-center gap-1 rounded-sm border border-border px-2 text-2xs text-foreground hover:bg-accent disabled:opacity-40"
                    onclick={() => void runBusy(ext.id, () => store.reloadExtension(ext.id))}
                  >
                    <RefreshCw class="size-3" />
                    <span>Reload</span>
                  </button>
                  <button
                    type="button"
                    class="flex h-6 items-center gap-1 rounded-sm border border-border px-2 text-2xs text-foreground hover:bg-accent"
                    onclick={() => void store.inspectServiceWorker(ext.id)}
                  >
                    <Terminal class="size-3" />
                    <span>Inspect SW</span>
                  </button>
                  <button
                    type="button"
                    title="Remove extension"
                    disabled={busyId === ext.id}
                    class="ml-auto flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-destructive/15 hover:text-destructive disabled:opacity-40"
                    onclick={() => void runBusy(ext.id, () => store.removeExtension(ext.id))}
                  >
                    <Trash2 class="size-3" />
                  </button>
                </div>
              </div>
            {/each}
          </div>
        </div>
      </aside>

      <div class="flex min-h-0 flex-col">
        {#if selected}
          <div class="flex flex-col gap-3 p-4">
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div class="min-w-0">
                <h2 class="text-sm font-semibold text-foreground">{selected.name}</h2>
                {#if selected.description}
                  <p class="mt-0.5 text-xs text-muted-foreground">{selected.description}</p>
                {/if}
              </div>
              <div class="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={busyId === selected.id}
                  class="flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs {selected.enabled
                    ? 'border-border text-foreground hover:bg-accent'
                    : 'border-border bg-muted text-muted-foreground hover:text-foreground'}"
                  onclick={() => void runBusy(selected.id, () => store.toggleExtension(selected.id, !selected.enabled))}
                >
                  <Power class="size-3.5" />
                  <span>{selected.enabled ? "Enabled" : "Disabled"}</span>
                </button>
                {#if selected.enabled}
                  <button
                    type="button"
                    disabled={busyId === selected.id}
                    class="flex h-7 items-center gap-1.5 rounded-md border border-border px-2.5 text-xs text-foreground hover:bg-accent"
                    onclick={() => void runBusy(selected.id, () => store.reloadExtension(selected.id))}
                  >
                    <RefreshCw class="size-3.5" />
                    <span>Reload</span>
                  </button>
                  {#if selected.source === "unpacked"}
                    <button
                      type="button"
                      class="flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs {selected.watching
                        ? 'border-ring bg-secondary text-secondary-foreground'
                        : 'border-border text-muted-foreground hover:bg-accent hover:text-foreground'}"
                      onclick={() => void store.watchExtension(selected.id, !selected.watching)}
                    >
                      <Eye class="size-3.5" />
                      <span>{selected.watching ? "Watching" : "Watch"}</span>
                    </button>
                  {/if}
                {/if}
                <button
                  type="button"
                  class="flex h-7 items-center gap-1.5 rounded-md border border-border px-2.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                  onclick={() => store.revealExtensionPath(selected.id)}
                >
                  <FolderOpen class="size-3.5" />
                  <span>Finder</span>
                </button>
              </div>
            </div>

            <div class="flex flex-col gap-1.5 rounded-md border border-border bg-muted/20 p-3 text-xs">
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-muted-foreground">ID</span>
                <button
                  type="button"
                  class="flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-2xs text-foreground hover:bg-accent"
                  onclick={() => copyId(selected.id)}
                >
                  <span>{selected.id}</span>
                  <Copy class="size-3 text-muted-foreground" />
                  {#if copiedId === selected.id}<span class="text-muted-foreground">copied</span>{/if}
                </button>
              </div>
              <div class="flex items-center gap-2">
                <span class="shrink-0 text-muted-foreground">Path</span>
                <span class="truncate font-mono text-2xs text-foreground" title={selected.path}>{selected.path}</span>
              </div>
              <div class="flex flex-wrap items-center gap-2 pt-1">
                <span class="text-muted-foreground">Service worker</span>
                <span
                  class="rounded px-1.5 py-0.5 font-mono text-2xs {selected.serviceWorker.status === 'running'
                    ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                    : 'bg-muted text-muted-foreground'}"
                >
                  {selected.serviceWorker.status}
                  {selected.serviceWorker.versionId !== null ? ` #${selected.serviceWorker.versionId}` : ""}
                </span>
                {#if selected.serviceWorker.status !== "none"}
                  <button
                    type="button"
                    class="flex h-6 items-center gap-1 rounded-sm border border-border bg-background px-2 text-2xs text-foreground hover:bg-accent"
                    onclick={() => void store.inspectServiceWorker(selected.id)}
                  >
                    <Terminal class="size-3" />
                    <span>Inspect service worker</span>
                  </button>
                  {#if selected.serviceWorker.status === "stopped"}
                    <button
                      type="button"
                      class="flex h-6 items-center gap-1 rounded-sm border border-border bg-background px-2 text-2xs text-foreground hover:bg-accent"
                      onclick={() => void store.startServiceWorker(selected.id)}
                    >
                      <Play class="size-3" />
                      <span>Start</span>
                    </button>
                  {/if}
                {/if}
                {#if selected.hasPopup}
                  <button
                    type="button"
                    class="flex h-6 items-center gap-1 rounded-sm border border-border bg-background px-2 text-2xs text-foreground hover:bg-accent"
                    onclick={() => void store.openPopup(selected.id, true)}
                  >
                    <ExternalLink class="size-3" />
                    <span>Inspect popup</span>
                  </button>
                {/if}
                {#if selected.hasOptions}
                  <button
                    type="button"
                    class="flex h-6 items-center gap-1 rounded-sm border border-border bg-background px-2 text-2xs text-foreground hover:bg-accent"
                    onclick={() => {
                      void store.openOptions(selected.id);
                      onOpenBrowser();
                    }}
                  >
                    <Settings class="size-3" />
                    <span>Options</span>
                  </button>
                {/if}
              </div>
              {#if selected.permissions.length > 0}
                <div class="flex flex-wrap items-center gap-1 pt-1">
                  <span class="mr-1 text-muted-foreground">Permissions</span>
                  {#each selected.permissions as perm (perm)}
                    <span class="rounded bg-muted px-1.5 py-px font-mono text-2xs text-muted-foreground">{perm}</span>
                  {/each}
                </div>
              {/if}
            </div>
          </div>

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
