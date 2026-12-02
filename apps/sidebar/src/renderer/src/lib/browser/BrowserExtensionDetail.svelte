<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Badge, Button } from "@context/ui";
  import CopyIcon from "@lucide/svelte/icons/copy";
  import ExternalLink from "@lucide/svelte/icons/external-link";
  import Eye from "@lucide/svelte/icons/eye";
  import FolderOpen from "@lucide/svelte/icons/folder-open";
  import Play from "@lucide/svelte/icons/play";
  import Power from "@lucide/svelte/icons/power";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import Settings from "@lucide/svelte/icons/settings";
  import Terminal from "@lucide/svelte/icons/terminal";
  import type { BrowserExtensionInfo } from "$shared/browser-ipc";
  import { copyPlain } from "../copy";
  import type { BrowserStore } from "./browser.svelte";

  const {
    store,
    selected,
    busy,
    runBusy,
    onOpenBrowser,
  }: {
    store: BrowserStore;
    selected: BrowserExtensionInfo;
    busy: boolean;
    runBusy: (id: string, fn: () => Promise<unknown>) => Promise<void>;
    onOpenBrowser: () => void;
  } = $props();

  let copiedId = $state<string | null>(null);

  function copyId(id: string): void {
    window.sidebar.copy(id);
    copiedId = id;
    setTimeout(() => {
      if (copiedId === id) copiedId = null;
    }, 1200);
  }
</script>

<div class="flex flex-col gap-3 p-4">
  <div class="flex flex-wrap items-start justify-between gap-2">
    <div class="min-w-0">
      <h2 class="text-sm font-semibold text-foreground">{selected.name}</h2>
      {#if selected.description}
        <p class="mt-0.5 text-xs text-muted-foreground">{selected.description}</p>
      {/if}
    </div>
    <div class="flex flex-wrap items-center gap-1.5">
      <Button
        variant={selected.enabled ? "outline" : "secondary"}
        size="default"
        disabled={busy}
        onclick={() => void runBusy(selected.id, () => store.toggleExtension(selected.id, !selected.enabled))}
      >
        <Power />
        <Copy id={selected.enabled ? "browser.extensions.enabled" : "browser.extensions.disabled"} />
      </Button>
      {#if selected.enabled}
        <Button
          variant="outline"
          size="default"
          disabled={busy}
          onclick={() => void runBusy(selected.id, () => store.reloadExtension(selected.id))}
        >
          <RefreshCw />
          <Copy id="browser.extensions.reload" />
        </Button>
        {#if selected.source === "unpacked"}
          <Button
            variant={selected.watching ? "secondary" : "outline"}
            size="default"
            onclick={() => void store.watchExtension(selected.id, !selected.watching)}
          >
            <Eye />
            <Copy id={selected.watching ? "browser.extensions.watching" : "browser.extensions.watch"} />
          </Button>
        {/if}
      {/if}
      <Button
        variant="outline"
        size="default"
        class="text-muted-foreground"
        onclick={() => store.revealExtensionPath(selected.id)}
      >
        <FolderOpen />
        <Copy id="browser.extensions.finder" />
      </Button>
    </div>
  </div>

  <div class="flex flex-col gap-2 rounded-panel border border-border bg-card p-3 text-xs">
    <div class="flex flex-wrap items-center gap-2">
      <span class="text-muted-foreground">
        <Copy id="browser.extensions.label_id" />
      </span>
      <Button
        variant="secondary"
        size="sm"
        aria-label={copyPlain("browser.extensions.copy_id")}
        class="font-mono text-2xs"
        onclick={() => copyId(selected.id)}
      >
        <span>{selected.id}</span>
        <CopyIcon class="size-3 text-muted-foreground" />
        {#if copiedId === selected.id}
          <span class="font-sans text-muted-foreground">
            <Copy id="browser.extensions.copied" />
          </span>
        {/if}
      </Button>
    </div>
    <div class="flex items-center gap-2">
      <span class="shrink-0 text-muted-foreground">
        <Copy id="browser.extensions.label_path" />
      </span>
      <span class="truncate font-mono text-2xs text-foreground">{selected.path}</span>
    </div>
    <div class="flex flex-wrap items-center gap-1.5 pt-0.5">
      <span class="mr-0.5 text-muted-foreground">
        <Copy id="browser.extensions.label_sw" />
      </span>
      <Badge variant={selected.serviceWorker.status === "running" ? "default" : "secondary"} class="tabular-nums">
        <Copy id="browser.extensions.sw_status" variant={selected.serviceWorker.status} />
        {#if selected.serviceWorker.versionId !== null}
          <span>#{selected.serviceWorker.versionId}</span>
        {/if}
      </Badge>
      {#if selected.serviceWorker.status !== "none"}
        <Button variant="outline" size="sm" onclick={() => void store.inspectServiceWorker(selected.id)}>
          <Terminal />
          <Copy id="browser.extensions.inspect_sw" />
        </Button>
        {#if selected.serviceWorker.status === "stopped"}
          <Button variant="outline" size="sm" onclick={() => void store.startServiceWorker(selected.id)}>
            <Play />
            <Copy id="browser.extensions.start_sw" />
          </Button>
        {/if}
      {/if}
      {#if selected.hasPopup}
        <Button variant="outline" size="sm" onclick={() => void store.openPopup(selected.id, true)}>
          <ExternalLink />
          <Copy id="browser.extensions.inspect_popup" />
        </Button>
      {/if}
      {#if selected.hasOptions}
        <Button
          variant="outline"
          size="sm"
          onclick={() => {
            void store.openOptions(selected.id);
            onOpenBrowser();
          }}
        >
          <Settings />
          <Copy id="browser.extensions.options" />
        </Button>
      {/if}
    </div>
    {#if selected.permissions.length > 0}
      <div class="flex flex-wrap items-center gap-1 pt-0.5">
        <span class="mr-1 text-muted-foreground">
          <Copy id="browser.extensions.label_permissions" />
        </span>
        {#each selected.permissions as perm (perm)}
          <Badge variant="secondary" class="font-mono text-muted-foreground">{perm}</Badge>
        {/each}
      </div>
    {/if}
  </div>
</div>
