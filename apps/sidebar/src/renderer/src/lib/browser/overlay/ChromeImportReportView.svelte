<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Icon } from "@context/ui";
  import type { ChromeImportReport } from "$shared/chrome-import";

  const { report }: { report: ChromeImportReport } = $props();
</script>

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
    <div class="flex items-center justify-between rounded-panel border border-border px-3 py-2 text-xs">
      <span class="font-medium text-foreground"><Copy id="browser.chrome_import.tab" variant="extensions" /></span>
      <span class="text-muted-foreground tabular-nums">
        <Copy
          id="browser.chrome_import.report_cookies_row"
          params={{
            imported: report.extensions.imported,
            skipped: report.extensions.skipped,
            failed: report.extensions.failed,
          }}
        />
      </span>
    </div>

    {#if report.extensions.storageCopied > 0}
      <p class="px-1 text-2xs text-muted-foreground">
        <Copy id="browser.chrome_import.report_storage_note" params={{ count: report.extensions.storageCopied }} />
      </p>
    {/if}

    <div class="flex items-center justify-between rounded-panel border border-border px-3 py-2 text-xs">
      <span class="font-medium text-foreground"><Copy id="browser.chrome_import.tab" variant="cookies" /></span>
      <span class="text-muted-foreground tabular-nums">
        <Copy
          id="browser.chrome_import.report_cookies_row"
          params={{
            imported: report.cookies.imported,
            skipped: report.cookies.skipped,
            failed: report.cookies.failed,
          }}
        />
      </span>
    </div>

    <div class="flex items-center justify-between rounded-panel border border-border px-3 py-2 text-xs">
      <span class="font-medium text-foreground"><Copy id="browser.chrome_import.tab" variant="bookmarks" /></span>
      <span class="text-muted-foreground tabular-nums">
        <Copy
          id="browser.chrome_import.report_row"
          params={{ imported: report.bookmarks.imported, skipped: report.bookmarks.skipped }}
        />
      </span>
    </div>

    <div class="flex items-center justify-between rounded-panel border border-border px-3 py-2 text-xs">
      <span class="font-medium text-foreground"><Copy id="browser.chrome_import.tab" variant="history" /></span>
      <span class="text-muted-foreground tabular-nums">
        <Copy id="browser.chrome_import.report_history_row" params={{ imported: report.history.imported }} />
      </span>
    </div>

    <div class="flex items-center justify-between rounded-panel border border-border px-3 py-2 text-xs">
      <span class="font-medium text-foreground"><Copy id="browser.chrome_import.tab" variant="permissions" /></span>
      <span class="text-muted-foreground tabular-nums">
        <Copy
          id="browser.chrome_import.report_row"
          params={{ imported: report.permissions.imported, skipped: report.permissions.skipped }}
        />
      </span>
    </div>
  </div>

  {#if Boolean(report.cookies.error) || report.extensions.errors.length > 0}
    <div
      class="flex flex-col gap-1 rounded-panel border border-destructive/40 bg-destructive/5 p-2.5 text-2xs text-destructive"
    >
      {#if report.cookies.error}
        <p>{report.cookies.error}</p>
      {/if}
      {#each report.extensions.errors as err, idx (`${idx}:${err}`)}
        <p>{err}</p>
      {/each}
    </div>
  {/if}
</div>
