<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, Icon, cn, type IconName } from "@context/ui";
  import { onMount } from "svelte";
  import { copyPlain } from "../../copy";
  import type { BrowserStore } from "../browser.svelte";
  import ChromeImportBookmarksPanel from "./ChromeImportBookmarksPanel.svelte";
  import ChromeImportCookiesPanel from "./ChromeImportCookiesPanel.svelte";
  import ChromeImportExtensionsPanel from "./ChromeImportExtensionsPanel.svelte";
  import ChromeImportHistoryPermissionsPanel from "./ChromeImportHistoryPermissionsPanel.svelte";
  import ChromeImportReportView from "./ChromeImportReportView.svelte";
  import { ChromeImportController, type ChromeImportTab } from "./chrome-import-state.svelte";

  const { store, onClose }: { store: BrowserStore; onClose: () => void } = $props();

  const ctrl = new ChromeImportController(() => store);

  const TABS: readonly { readonly id: ChromeImportTab; readonly icon: IconName }[] = [
    { id: "extensions", icon: "puzzle" },
    { id: "cookies", icon: "key" },
    { id: "bookmarks", icon: "pin" },
    { id: "history", icon: "clock" },
    { id: "permissions", icon: "lock" },
  ];

  onMount(() => {
    void ctrl.init();
  });
</script>

<div class="flex items-center justify-between gap-3 border-b border-pod-border px-4 py-3">
  <div class="flex min-w-0 items-center gap-2">
    <Icon name="download" class="size-4 shrink-0 text-muted-foreground" />
    <h2 class="truncate text-sm font-medium text-foreground">
      <Copy id="browser.chrome_import.title" />
    </h2>
  </div>

  <div class="flex items-center gap-1.5">
    {#if ctrl.profiles.length > 0}
      <label class="sr-only" for="chrome-import-profile">
        <Copy id="browser.chrome_import.profile_label" />
      </label>
      <select
        id="chrome-import-profile"
        value={ctrl.selectedProfileId ?? ""}
        disabled={ctrl.loading || ctrl.importing}
        class="h-7 rounded-control border border-border bg-muted/40 px-2 text-xs text-foreground outline-none focus:border-ring focus:ring-2 focus:ring-ring/30"
        onchange={(e) => void ctrl.selectProfile(e.currentTarget.value)}
      >
        {#each ctrl.profiles as profile (profile.id)}
          <option value={profile.id}>{profile.name}</option>
        {/each}
      </select>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={ctrl.loading || ctrl.importing || !ctrl.selectedProfileId}
        aria-label={copyPlain("browser.chrome_import.refresh")}
        onclick={() => ctrl.selectedProfileId && void ctrl.selectProfile(ctrl.selectedProfileId)}
      >
        <Icon name="refresh" class="size-3.5" />
      </Button>
    {/if}
    <Button
      variant="ghost"
      size="icon-sm"
      disabled={ctrl.importing}
      aria-label={copyPlain("browser.chrome_import.close")}
      onclick={onClose}
    >
      <Icon name="x" class="size-3.5" />
    </Button>
  </div>
</div>

{#if ctrl.report}
  <ChromeImportReportView report={ctrl.report} />
{:else if ctrl.loading}
  <div class="flex min-h-64 flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
    <Copy id="browser.chrome_import.loading" />
  </div>
{:else if ctrl.loadError}
  <div class="flex min-h-64 flex-1 items-center justify-center p-6 text-xs text-destructive">
    {ctrl.loadError}
  </div>
{:else if ctrl.profiles.length === 0 || !ctrl.preview}
  <div class="flex min-h-64 flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
    <Copy id="browser.chrome_import.no_profiles" />
  </div>
{:else}
  <div class="flex gap-1 overflow-x-auto border-b border-border px-4 py-2" role="tablist">
    {#each TABS as tab (tab.id)}
      {@const count = ctrl.tabBadge(tab.id)}
      <Button
        variant={ctrl.activeTab === tab.id ? "secondary" : "ghost"}
        size="sm"
        role="tab"
        aria-selected={ctrl.activeTab === tab.id}
        class={cn("shrink-0 gap-1.5", ctrl.activeTab !== tab.id && "text-muted-foreground")}
        onclick={() => (ctrl.activeTab = tab.id)}
      >
        <Icon name={tab.icon} class="size-3.5" />
        <Copy id="browser.chrome_import.tab" variant={tab.id} />
        {#if count > 0}
          <span class="rounded-control bg-muted px-1 text-2xs text-foreground tabular-nums">{count}</span>
        {/if}
      </Button>
    {/each}
  </div>

  {#if ctrl.preview.warnings.length > 0}
    <div class="border-b border-border bg-muted/30 px-4 py-1.5 text-2xs text-muted-foreground">
      {ctrl.preview.warnings.join(", ")}
    </div>
  {/if}

  {#if ctrl.importError}
    <div role="alert" class="border-b border-destructive/40 bg-destructive/10 px-4 py-1.5 text-2xs text-destructive">
      {ctrl.importError}
    </div>
  {/if}

  <div class="flex min-h-0 flex-1 flex-col overflow-hidden">
    {#if ctrl.activeTab === "extensions"}
      <ChromeImportExtensionsPanel {ctrl} />
    {:else if ctrl.activeTab === "cookies"}
      <ChromeImportCookiesPanel {ctrl} />
    {:else if ctrl.activeTab === "bookmarks"}
      <ChromeImportBookmarksPanel {ctrl} />
    {:else if ctrl.activeTab === "history"}
      <ChromeImportHistoryPermissionsPanel {ctrl} mode="history" />
    {:else}
      <ChromeImportHistoryPermissionsPanel {ctrl} mode="permissions" />
    {/if}
  </div>
{/if}

<div class="flex items-center justify-between gap-2 border-t border-border px-4 py-2.5">
  <div class="min-w-0 truncate text-2xs text-muted-foreground tabular-nums">
    {#if !ctrl.report && !ctrl.loading && ctrl.preview && !ctrl.hasSelection}
      <Copy id="browser.chrome_import.summary_empty" />
    {:else if !ctrl.report && ctrl.selectedCookieDomains.size > 0}
      <Copy id="browser.chrome_import.cookie_count" params={{ count: ctrl.selectedCookieCount }} />
    {/if}
  </div>
  <div class="flex shrink-0 items-center gap-2">
    {#if ctrl.report}
      <Button
        variant="outline"
        size="default"
        onclick={() => ctrl.selectedProfileId && void ctrl.selectProfile(ctrl.selectedProfileId)}
      >
        <Copy id="browser.chrome_import.import_more" />
      </Button>
      <Button variant="default" size="default" onclick={onClose}>
        <Copy id="browser.chrome_import.done" />
      </Button>
    {:else}
      <Button variant="outline" size="default" disabled={ctrl.importing} onclick={onClose}>
        <Copy id="browser.chrome_import.cancel" />
      </Button>
      <Button
        variant="default"
        size="default"
        disabled={ctrl.loading || ctrl.importing || !ctrl.hasSelection}
        onclick={() => void ctrl.runImport()}
      >
        <Copy id={ctrl.importing ? "browser.chrome_import.importing" : "browser.chrome_import.confirm"} />
      </Button>
    {/if}
  </div>
</div>
