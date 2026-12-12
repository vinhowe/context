<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Badge, Button, Icon, cn, type IconName } from "@context/ui";
  import { onMount } from "svelte";
  import type { ChromeImportReport } from "$shared/chrome-import";
  import { copyPlain, draftPlaceholder } from "../../copy";
  import type { BrowserStore } from "../browser.svelte";
  import {
    ChromeImportController,
    HISTORY_WINDOWS,
    permissionKey,
    type ChromeImportTab,
  } from "./chrome-import-state.svelte";

  const { store, onClose }: { store: BrowserStore; onClose: () => void } = $props();

  const ctrl = new ChromeImportController(() => store);

  const TABS: readonly { readonly id: ChromeImportTab; readonly icon: IconName }[] = [
    { id: "extensions", icon: "puzzle" },
    { id: "cookies", icon: "key" },
    { id: "bookmarks", icon: "pin" },
    { id: "history", icon: "clock" },
    { id: "permissions", icon: "lock" },
  ];

  const visibleExts = $derived.by(() => {
    const all = ctrl.preview?.extensions ?? [];
    const q = ctrl.extFilter.trim().toLowerCase();
    return q
      ? all.filter(
          (e) => e.name.toLowerCase().includes(q) || e.description.toLowerCase().includes(q) || e.id.includes(q),
        )
      : all;
  });

  const visibleDomains = $derived.by(() => {
    const all = ctrl.preview?.cookies ?? [];
    const q = ctrl.cookieFilter.trim().toLowerCase();
    return q ? all.filter((d) => d.domain.includes(q) || d.hosts.some((h) => h.toLowerCase().includes(q))) : all;
  });

  const folders = $derived(ctrl.preview?.bookmarkFolders ?? []);
  const perms = $derived(ctrl.preview?.permissions ?? []);

  function hostOf(rawUrl: string): string {
    try {
      return new URL(rawUrl).hostname;
    } catch {
      return rawUrl;
    }
  }

  onMount(() => {
    void ctrl.init();
  });
</script>

{#snippet selectButtons(onAll: () => void, onNone: () => void, onNew?: () => void)}
  <div class="flex items-center gap-1">
    <Button variant="ghost" size="sm" onclick={onAll}><Copy id="browser.chrome_import.select_all" /></Button>
    {#if onNew}
      <Button variant="ghost" size="sm" onclick={onNew}><Copy id="browser.chrome_import.select_new" /></Button>
    {/if}
    <Button variant="ghost" size="sm" onclick={onNone}><Copy id="browser.chrome_import.select_none" /></Button>
  </div>
{/snippet}

{#snippet searchToolbar(
  value: string,
  onInput: (next: string) => void,
  placeholderId: "browser.chrome_import.search_extensions" | "browser.chrome_import.search_cookies",
  onAll: () => void,
  onNone: () => void,
  onNew?: () => void,
)}
  <div class="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
    <div class="relative min-w-44 flex-1">
      <Icon
        name="search"
        class="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
      />
      <input
        {value}
        oninput={(e) => onInput(e.currentTarget.value)}
        type="text"
        aria-label={copyPlain(placeholderId)}
        placeholder={copyPlain(placeholderId)}
        class={cn(
          "h-7 w-full rounded-control border border-border bg-muted/40 pr-2.5 pl-7 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-ring focus:bg-background focus:ring-2 focus:ring-ring/30 dark:bg-input/30",
          draftPlaceholder(placeholderId),
        )}
      />
    </div>
    {@render selectButtons(onAll, onNone, onNew)}
  </div>
{/snippet}

{#snippet emptyNotice(
  id:
    | "browser.chrome_import.empty_extensions"
    | "browser.chrome_import.empty_cookies"
    | "browser.chrome_import.empty_bookmarks"
    | "browser.chrome_import.empty_permissions"
    | "browser.chrome_import.empty_filter",
)}
  <p class="py-12 text-center text-xs text-muted-foreground"><Copy {id} /></p>
{/snippet}

{#snippet reportRow(
  variant: ChromeImportTab,
  copyId:
    | "browser.chrome_import.report_cookies_row"
    | "browser.chrome_import.report_row"
    | "browser.chrome_import.report_history_row",
  params: Record<string, number>,
)}
  <div class="flex items-center justify-between rounded-panel border border-border px-3 py-2 text-xs">
    <span class="font-medium text-foreground"><Copy id="browser.chrome_import.tab" {variant} /></span>
    <span class="text-muted-foreground tabular-nums"><Copy id={copyId} {params} /></span>
  </div>
{/snippet}

{#snippet reportView(report: ChromeImportReport)}
  <div class="flex min-h-56 flex-1 flex-col gap-3 overflow-y-auto p-4">
    <div class="flex items-center gap-2">
      <Icon
        name={report.ok ? "check-circle" : "alert-triangle"}
        class={report.ok ? "size-4 text-foreground" : "size-4 text-destructive"}
      />
      <span class="text-sm font-medium text-foreground">
        <Copy id={report.ok ? "browser.chrome_import.report_title_ok" : "browser.chrome_import.report_title_partial"} />
      </span>
    </div>
    <div class="grid grid-cols-1 gap-1.5">
      {@render reportRow("extensions", "browser.chrome_import.report_cookies_row", {
        imported: report.extensions.imported,
        skipped: report.extensions.skipped,
        failed: report.extensions.failed,
      })}
      {#if report.extensions.storageCopied > 0}
        <p class="px-1 text-2xs text-muted-foreground">
          <Copy id="browser.chrome_import.report_storage_note" params={{ count: report.extensions.storageCopied }} />
        </p>
      {/if}
      {@render reportRow("cookies", "browser.chrome_import.report_cookies_row", {
        imported: report.cookies.imported,
        skipped: report.cookies.skipped,
        failed: report.cookies.failed,
      })}
      {@render reportRow("bookmarks", "browser.chrome_import.report_row", {
        imported: report.bookmarks.imported,
        skipped: report.bookmarks.skipped,
      })}
      {@render reportRow("history", "browser.chrome_import.report_history_row", {
        imported: report.history.imported,
      })}
      {@render reportRow("permissions", "browser.chrome_import.report_row", {
        imported: report.permissions.imported,
        skipped: report.permissions.skipped,
      })}
    </div>
    {#if Boolean(report.cookies.error) || report.extensions.errors.length > 0}
      <div
        class="flex flex-col gap-1 rounded-panel border border-destructive/40 bg-destructive/5 p-2.5 text-2xs text-destructive"
      >
        {#if report.cookies.error}<p>{report.cookies.error}</p>{/if}
        {#each report.extensions.errors as err, idx (`${idx}:${err}`)}
          <p>{err}</p>
        {/each}
      </div>
    {/if}
  </div>
{/snippet}

{#snippet extensionsPanel()}
  {@const allExts = ctrl.preview?.extensions ?? []}
  {@render searchToolbar(
    ctrl.extFilter,
    (v) => (ctrl.extFilter = v),
    "browser.chrome_import.search_extensions",
    () => ctrl.selectedExtIds.replace(allExts.map((e) => e.id)),
    () => ctrl.selectedExtIds.clear(),
    () => ctrl.selectedExtIds.replace(allExts.filter((e) => !e.alreadyInstalled).map((e) => e.id)),
  )}
  <div class="flex items-center justify-between border-b border-border/60 bg-muted/20 px-4 py-1.5">
    <label class="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
      <input type="checkbox" bind:checked={ctrl.copyExtStorage} class="accent-primary" />
      <Copy id="browser.chrome_import.copy_extension_storage" />
    </label>
  </div>
  <div class="min-h-56 flex-1 overflow-y-auto px-2 py-2">
    {#if allExts.length === 0}
      {@render emptyNotice("browser.chrome_import.empty_extensions")}
    {:else if visibleExts.length === 0}
      {@render emptyNotice("browser.chrome_import.empty_filter")}
    {:else}
      <div class="flex flex-col gap-1">
        {#each visibleExts as ext (ext.id)}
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
              onchange={() => ctrl.selectedExtIds.toggle(ext.id)}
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
                  <Badge variant="secondary" size="xs"><Copy id="browser.chrome_import.installed_badge" /></Badge>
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
{/snippet}

{#snippet cookiesPanel()}
  {@const visibleKeys = visibleDomains.map((d) => d.domain)}
  {@render searchToolbar(
    ctrl.cookieFilter,
    (v) => (ctrl.cookieFilter = v),
    "browser.chrome_import.search_cookies",
    () => ctrl.selectedCookieDomains.addAll(visibleKeys),
    () => ctrl.selectedCookieDomains.removeAll(visibleKeys),
  )}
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
      {@render emptyNotice("browser.chrome_import.empty_cookies")}
    {:else if visibleDomains.length === 0}
      {@render emptyNotice("browser.chrome_import.empty_filter")}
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
                onchange={() => ctrl.selectedCookieDomains.toggle(item.domain)}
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
{/snippet}

{#snippet bookmarksPanel()}
  <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
    <div class="flex items-center gap-1">
      <Button
        variant={ctrl.bookmarkMode === "pin" ? "secondary" : "ghost"}
        size="sm"
        onclick={() => (ctrl.bookmarkMode = "pin")}
      >
        <Icon name="pin" class="size-3.5" />
        <Copy id="browser.chrome_import.bookmark_mode_pin" />
      </Button>
      <Button
        variant={ctrl.bookmarkMode === "tabs" ? "secondary" : "ghost"}
        size="sm"
        onclick={() => (ctrl.bookmarkMode = "tabs")}
      >
        <Icon name="globe" class="size-3.5" />
        <Copy id="browser.chrome_import.bookmark_mode_tabs" />
      </Button>
    </div>
    {@render selectButtons(
      () => ctrl.selectedBookmarkUrls.replace(folders.flatMap((f) => f.bookmarks.map((b) => b.url))),
      () => ctrl.selectedBookmarkUrls.clear(),
    )}
  </div>
  <div class="min-h-56 flex-1 overflow-y-auto px-2 py-2">
    {#if folders.length === 0}
      {@render emptyNotice("browser.chrome_import.empty_bookmarks")}
    {:else}
      <div class="flex flex-col gap-1">
        {#each folders as folder, folderIdx (`${folder.id}:${folderIdx}`)}
          {@const urls = folder.bookmarks.map((b) => b.url)}
          {@const selectedInFolder = urls.filter((u) => ctrl.selectedBookmarkUrls.has(u)).length}
          {@const allChecked = urls.length > 0 && selectedInFolder === urls.length}
          {@const expanded = ctrl.expandedFolders.has(folder.id)}
          <div class="rounded-panel border border-border/70 bg-background">
            <div class="flex items-center gap-2 px-2.5 py-1.5">
              <input
                type="checkbox"
                checked={allChecked}
                indeterminate={selectedInFolder > 0 && !allChecked}
                onchange={() => ctrl.selectedBookmarkUrls.toggleGroup(urls)}
                class="shrink-0 accent-primary"
              />
              <button
                type="button"
                class="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                onclick={() => ctrl.expandedFolders.toggle(folder.id)}
              >
                <Icon
                  name={expanded ? "chevron-down" : "chevron-right"}
                  class="size-3.5 shrink-0 text-muted-foreground"
                />
                <Icon name="folder" class="size-3.5 shrink-0 text-muted-foreground" />
                <span class="truncate text-xs font-medium text-foreground">{folder.path}</span>
                <span class="ml-auto shrink-0 text-2xs text-muted-foreground tabular-nums">
                  {selectedInFolder} / {urls.length}
                </span>
              </button>
            </div>
            {#if expanded}
              <div class="flex flex-col gap-0.5 border-t border-border/60 px-2 py-1.5">
                {#each folder.bookmarks as bm, bmIdx (`${folder.id}:${bmIdx}:${bm.url}`)}
                  {@const checked = ctrl.selectedBookmarkUrls.has(bm.url)}
                  <label
                    class={cn(
                      "flex cursor-pointer items-center justify-between gap-2 rounded-control px-2 py-1 text-xs select-none",
                      checked ? "bg-secondary/50 text-foreground" : "text-muted-foreground hover:bg-muted/40",
                    )}
                  >
                    <span class="flex min-w-0 items-center gap-2">
                      <input
                        type="checkbox"
                        {checked}
                        onchange={() => ctrl.selectedBookmarkUrls.toggle(bm.url)}
                        class="shrink-0 accent-primary"
                      />
                      <span class="truncate text-foreground">{bm.title}</span>
                    </span>
                    <span class="shrink-0 text-2xs text-muted-foreground">{hostOf(bm.url)}</span>
                  </label>
                {/each}
              </div>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
  </div>
{/snippet}

{#snippet historyPanel()}
  <div class="flex min-h-56 flex-1 flex-col gap-3 p-4">
    <label class="flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground select-none">
      <input type="checkbox" bind:checked={ctrl.historyEnabled} class="accent-primary" />
      <Copy id="browser.chrome_import.history_enable" />
    </label>
    <div class="grid grid-cols-2 gap-2">
      {#each HISTORY_WINDOWS as win (win.key)}
        {@const count = ctrl.historyWindowCount(win.key)}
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
{/snippet}

{#snippet permissionsPanel()}
  <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
    <label class="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
      <input type="checkbox" bind:checked={ctrl.overwritePerms} class="accent-primary" />
      <Copy id="browser.chrome_import.permissions_overwrite" />
    </label>
    {@render selectButtons(
      () => ctrl.selectedPermKeys.replace(perms.map(permissionKey)),
      () => ctrl.selectedPermKeys.clear(),
    )}
  </div>
  <div class="min-h-56 flex-1 overflow-y-auto px-2 py-2">
    {#if perms.length === 0}
      {@render emptyNotice("browser.chrome_import.empty_permissions")}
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
                onchange={() => ctrl.selectedPermKeys.toggle(key)}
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
{/snippet}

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
  {@render reportView(ctrl.report)}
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
      {@render extensionsPanel()}
    {:else if ctrl.activeTab === "cookies"}
      {@render cookiesPanel()}
    {:else if ctrl.activeTab === "bookmarks"}
      {@render bookmarksPanel()}
    {:else if ctrl.activeTab === "history"}
      {@render historyPanel()}
    {:else}
      {@render permissionsPanel()}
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
