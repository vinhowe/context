<script lang="ts">
  import { Icon } from "@context/ui";
  import Copy from "./Copy.svelte";
  import { copyText } from "./copy-ref.ts";
  import { getCopyStore } from "./copy-store.svelte";
  import { devFeedback } from "./feedback.svelte";

  const copyStore = getCopyStore();
  let copiedSha = $state(false);

  const branchLabel = $derived(devFeedback.buildBranch ?? "detached");
  const shortSha = $derived(devFeedback.buildCommit ? devFeedback.buildCommit.slice(0, 7) : "");
  const isMain = $derived(
    devFeedback.buildBranch === "main" || (!devFeedback.buildBranch && devFeedback.buildSummary?.onMain === true),
  );
  const closeLabel = $derived(copyText(copyStore, "dev.build.close_label").text);
  const copyShaLabel = $derived(copyText(copyStore, "dev.build.copy_sha").text);

  async function copySha(): Promise<void> {
    if (!devFeedback.buildCommit) return;
    try {
      await navigator.clipboard.writeText(devFeedback.buildCommit);
      copiedSha = true;
      setTimeout(() => {
        copiedSha = false;
      }, 1400);
    } catch {
      // Clipboard may be unavailable in non-secure contexts.
    }
  }
</script>

<div
  data-dev-overlay="true"
  data-build-popover="true"
  class="fixed right-2 bottom-17.5 z-94 flex max-h-[calc(100dvh-5rem)] w-[min(336px,calc(100vw-16px))] flex-col overflow-y-auto rounded-popover border border-border bg-popover/95 p-3 font-sans text-popover-foreground shadow-xl backdrop-blur-md"
>
  <div class="mb-2 flex shrink-0 items-center justify-between gap-1.5">
    <div class="flex items-center gap-1.5">
      <span class="text-xs font-semibold"><Copy id="dev.build.title" /></span>
      <span
        class="rounded-full border px-1.5 py-px text-3xs font-medium {isMain
          ? 'border-border bg-muted text-muted-foreground'
          : 'border-warning/40 bg-warning/15 text-warning'}"
      >
        <Copy id={isMain ? "dev.build.main" : "dev.build.branch"} />
      </span>
      {#if devFeedback.buildDirty}
        <span
          class="rounded-full border border-warning/40 bg-warning/15 px-1.5 py-px text-3xs font-medium text-warning"
        >
          <Copy id="dev.build.dirty" />
        </span>
      {/if}
    </div>
    <button
      type="button"
      aria-label={closeLabel}
      class="inline-flex size-6 cursor-pointer items-center justify-center rounded-control text-muted-foreground hover:bg-accent hover:text-accent-foreground"
      onclick={() => {
        devFeedback.buildPopoverOpen = false;
      }}
    >
      <Icon name="x" size={14} strokeWidth={1.6} />
    </button>
  </div>

  <div class="mb-2.5 rounded-panel border border-border bg-muted/40 px-2.5 py-2">
    <div class="flex items-center justify-between gap-1.5">
      <span class="truncate text-xs font-semibold text-foreground">{branchLabel}</span>
      {#if shortSha}
        <button
          type="button"
          class="shrink-0 cursor-pointer rounded-control border border-border bg-card px-1.5 py-0.5 text-2xs text-foreground tabular-nums hover:bg-accent hover:text-accent-foreground"
          aria-label={copyShaLabel}
          onclick={() => void copySha()}
        >
          {#if copiedSha}
            <Copy id="dev.build.copied" />
          {:else}
            {shortSha}
          {/if}
        </button>
      {/if}
    </div>
    {#if devFeedback.buildSummary?.subject}
      <p class="mt-1 line-clamp-2 text-2xs leading-snug text-muted-foreground">{devFeedback.buildSummary.subject}</p>
    {/if}
  </div>

  {#if devFeedback.pendingUpdate}
    {@const staged = devFeedback.pendingUpdate}
    <div class="mb-2.5 rounded-panel border border-warning/35 bg-warning/10 px-2.5 py-2">
      <div class="flex items-center justify-between gap-1.5">
        <div class="flex min-w-0 items-center gap-1.5">
          <span
            class="rounded-full border border-warning/40 bg-warning/15 px-1.5 py-px text-3xs font-medium text-warning"
          >
            <Copy id="dev.build.staged" />
          </span>
          <span class="truncate text-xs font-semibold text-foreground">{staged.branch ?? staged.sha}</span>
          {#if staged.dirty}
            <span
              class="rounded-full border border-warning/40 bg-warning/15 px-1.5 py-px text-3xs font-medium text-warning"
            >
              <Copy id="dev.build.dirty" />
            </span>
          {/if}
        </div>
        <span class="shrink-0 text-2xs text-muted-foreground tabular-nums">{staged.sha}</span>
      </div>
      <p class="mt-1 line-clamp-2 text-2xs leading-snug text-muted-foreground">{staged.subject}</p>
      <button
        type="button"
        class="mt-2 h-6.5 w-full cursor-pointer rounded-control border border-warning/70 bg-warning text-2xs font-semibold text-primary-foreground hover:bg-warning/90 disabled:opacity-75"
        disabled={devFeedback.restartingUpdate}
        onclick={() => devFeedback.restartToUpdate()}
      >
        <Copy
          id={staged.reloadOnly
            ? devFeedback.restartingUpdate
              ? "dev.build.reloading"
              : "dev.build.reload"
            : devFeedback.restartingUpdate
              ? "dev.build.restarting"
              : "dev.build.restart"}
        />
      </button>
    </div>
  {/if}

  <div class="flex min-h-0 flex-1 flex-col">
    <div class="mb-1.5 flex shrink-0 items-center justify-between gap-1.5 text-2xs font-medium text-muted-foreground">
      <span><Copy id="dev.build.included_heading" /></span>
      {#if devFeedback.buildSummary}
        <span class="text-foreground tabular-nums">{devFeedback.buildSummary.includedVerify.length}</span>
      {/if}
    </div>

    {#if devFeedback.buildSummaryLoading}
      <p class="m-0 text-2xs text-muted-foreground"><Copy id="dev.build.checking" /></p>
    {:else if !devFeedback.buildSummary}
      <p class="m-0 text-2xs text-muted-foreground"><Copy id="dev.build.offline" /></p>
    {:else if devFeedback.buildSummary.includedVerify.length === 0}
      <p class="m-0 text-2xs text-muted-foreground"><Copy id="dev.build.none_included" /></p>
    {:else}
      <ul class="m-0 flex max-h-45 min-h-0 flex-1 list-none flex-col gap-1 overflow-y-auto p-0">
        {#each devFeedback.buildSummary.includedVerify as issue (issue.id)}
          <li class="min-w-0">
            {#if devFeedback.canOpenTracker}
              <button
                type="button"
                class="flex w-full cursor-pointer items-baseline gap-1.5 rounded-control border border-transparent bg-muted/50 px-2 py-1 text-left text-2xs text-foreground hover:border-border hover:bg-accent"
                onclick={() => {
                  devFeedback.buildPopoverOpen = false;
                  devFeedback.openTracker(issue.id);
                }}
              >
                <span class="shrink-0 text-3xs font-semibold text-warning tabular-nums">{issue.id}</span>
                <span class="truncate">{issue.title}</span>
              </button>
            {:else}
              <div
                class="flex w-full items-baseline gap-1.5 rounded-control border border-transparent bg-muted/50 px-2 py-1 text-left text-2xs text-foreground"
              >
                <span class="shrink-0 text-3xs font-semibold text-warning tabular-nums">{issue.id}</span>
                <span class="truncate">{issue.title}</span>
              </div>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </div>

  {#if devFeedback.buildSummary && devFeedback.buildSummary.missingVerifyCount > 0}
    <div class="mt-2.5 flex items-center justify-between gap-1.5 border-t border-border pt-2">
      <span class="text-2xs text-muted-foreground">
        <Copy
          id={devFeedback.buildSummary.missingVerifyCount === 1 ? "dev.build.missing_one" : "dev.build.missing_other"}
          params={{ count: devFeedback.buildSummary.missingVerifyCount }}
        />
      </span>
      {#if devFeedback.canOpenTracker}
        <button
          type="button"
          class="h-5.5 cursor-pointer rounded-control border border-border bg-card px-2 text-2xs font-medium text-foreground hover:bg-accent hover:text-accent-foreground"
          onclick={() => {
            devFeedback.buildPopoverOpen = false;
            devFeedback.openTracker();
          }}
        >
          <Copy id="dev.build.tracker" />
        </button>
      {/if}
    </div>
  {/if}
</div>
