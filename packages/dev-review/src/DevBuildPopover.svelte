<script lang="ts">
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

<div data-dev-overlay="true" data-build-popover="true" class="dr-build-pop">
  <div class="dr-build-head">
    <div class="dr-build-badges">
      <span class="dr-build-title"><Copy id="dev.build.title" /></span>
      <span class="dr-build-tag {isMain ? '' : 'dr-build-tag-branch'}">
        <Copy id={isMain ? "dev.build.main" : "dev.build.branch"} />
      </span>
      {#if devFeedback.buildDirty}
        <span class="dr-build-tag dr-build-tag-branch"><Copy id="dev.build.dirty" /></span>
      {/if}
    </div>
    <button
      type="button"
      aria-label={closeLabel}
      class="dr-build-close"
      onclick={() => {
        devFeedback.buildPopoverOpen = false;
      }}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6">
        <path d="M4 4l8 8M12 4l-8 8" stroke-linecap="round" />
      </svg>
    </button>
  </div>

  <div class="dr-build-meta">
    <div class="dr-build-row">
      <span class="dr-build-branch">{branchLabel}</span>
      {#if shortSha}
        <button type="button" class="dr-build-sha" aria-label={copyShaLabel} onclick={() => void copySha()}>
          {#if copiedSha}
            <Copy id="dev.build.copied" />
          {:else}
            {shortSha}
          {/if}
        </button>
      {/if}
    </div>
    {#if devFeedback.buildSummary?.subject}
      <p class="dr-build-subject">{devFeedback.buildSummary.subject}</p>
    {/if}
  </div>

  {#if devFeedback.pendingUpdate}
    {@const staged = devFeedback.pendingUpdate}
    <div class="dr-build-staged">
      <div class="dr-build-row">
        <div class="dr-build-badges">
          <span class="dr-build-tag dr-build-tag-branch"><Copy id="dev.build.staged" /></span>
          <span class="dr-build-branch">{staged.branch ?? staged.sha}</span>
          {#if staged.dirty}
            <span class="dr-build-tag dr-build-tag-branch"><Copy id="dev.build.dirty" /></span>
          {/if}
        </div>
        <span class="dr-build-sha-static">{staged.sha}</span>
      </div>
      <p class="dr-build-subject">{staged.subject}</p>
      <button
        type="button"
        class="dr-build-restart"
        disabled={devFeedback.restartingUpdate}
        onclick={() => devFeedback.restartToUpdate()}
      >
        <Copy id={devFeedback.restartingUpdate ? "dev.build.restarting" : "dev.build.restart"} />
      </button>
    </div>
  {/if}

  <div class="dr-build-section">
    <div class="dr-build-section-head">
      <span><Copy id="dev.build.included_heading" /></span>
      {#if devFeedback.buildSummary}
        <span class="dr-build-num">{devFeedback.buildSummary.includedVerify.length}</span>
      {/if}
    </div>

    {#if devFeedback.buildSummaryLoading}
      <p class="dr-build-muted"><Copy id="dev.build.checking" /></p>
    {:else if !devFeedback.buildSummary}
      <p class="dr-build-muted"><Copy id="dev.build.offline" /></p>
    {:else if devFeedback.buildSummary.includedVerify.length === 0}
      <p class="dr-build-muted"><Copy id="dev.build.none_included" /></p>
    {:else}
      <ul class="dr-build-list">
        {#each devFeedback.buildSummary.includedVerify as issue (issue.id)}
          <li class="dr-build-item">
            {#if devFeedback.canOpenTracker}
              <button
                type="button"
                class="dr-build-issue-btn"
                onclick={() => {
                  devFeedback.buildPopoverOpen = false;
                  devFeedback.openTracker(issue.id);
                }}
              >
                <span class="dr-build-issue-id">{issue.id}</span>
                <span class="dr-build-issue-title">{issue.title}</span>
              </button>
            {:else}
              <div class="dr-build-issue-row">
                <span class="dr-build-issue-id">{issue.id}</span>
                <span class="dr-build-issue-title">{issue.title}</span>
              </div>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </div>

  {#if devFeedback.buildSummary && devFeedback.buildSummary.missingVerifyCount > 0}
    <div class="dr-build-foot">
      <span class="dr-build-muted">
        <Copy
          id={devFeedback.buildSummary.missingVerifyCount === 1 ? "dev.build.missing_one" : "dev.build.missing_other"}
          params={{ count: devFeedback.buildSummary.missingVerifyCount }}
        />
      </span>
      {#if devFeedback.canOpenTracker}
        <button
          type="button"
          class="dr-build-tracker"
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

<style>
  .dr-build-pop {
    position: fixed;
    bottom: 70px;
    right: 8px;
    z-index: 94;
    width: min(336px, calc(100vw - 16px));
    padding: 12px;
    border-radius: 14px;
    border: 1px solid #3f3f46;
    background: rgba(10, 10, 10, 0.96);
    color: #f4f4f5;
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45);
    backdrop-filter: blur(12px);
    font-family:
      ui-sans-serif,
      system-ui,
      -apple-system,
      sans-serif;
    box-sizing: border-box;
  }
  .dr-build-head,
  .dr-build-badges,
  .dr-build-row,
  .dr-build-section-head,
  .dr-build-foot {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .dr-build-head,
  .dr-build-row,
  .dr-build-section-head,
  .dr-build-foot {
    justify-content: space-between;
  }
  .dr-build-head {
    margin-bottom: 8px;
  }
  .dr-build-title {
    font-size: 12px;
    font-weight: 600;
  }
  .dr-build-tag {
    padding: 1px 6px;
    border-radius: 9999px;
    border: 1px solid #3f3f46;
    background: #18181b;
    color: #d4d4d8;
    font-size: 10px;
    font-weight: 500;
  }
  .dr-build-tag-branch {
    border-color: rgba(251, 191, 36, 0.45);
    background: rgba(251, 191, 36, 0.14);
    color: #fcd34d;
  }
  .dr-build-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    padding: 0;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: #a1a1aa;
    cursor: pointer;
  }
  .dr-build-close:hover {
    background: #27272a;
    color: #f4f4f5;
  }
  .dr-build-meta {
    padding: 8px 10px;
    border-radius: 8px;
    border: 1px solid #27272a;
    background: #141416;
    margin-bottom: 10px;
  }
  .dr-build-branch {
    font-size: 12px;
    font-weight: 600;
    color: #fafafa;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dr-build-sha {
    flex-shrink: 0;
    padding: 2px 6px;
    border-radius: 6px;
    border: 1px solid #3f3f46;
    background: #18181b;
    color: #d4d4d8;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
  }
  .dr-build-sha:hover {
    background: #27272a;
    color: #fafafa;
  }
  .dr-build-subject {
    margin: 5px 0 0;
    font-size: 11px;
    line-height: 1.4;
    color: #a1a1aa;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .dr-build-section-head {
    font-size: 11px;
    font-weight: 500;
    color: #a1a1aa;
    margin-bottom: 6px;
  }
  .dr-build-num {
    font-variant-numeric: tabular-nums;
    color: #e4e4e7;
  }
  .dr-build-muted {
    margin: 0;
    font-size: 11px;
    color: #71717a;
  }
  .dr-build-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 180px;
    overflow-y: auto;
  }
  .dr-build-item {
    min-width: 0;
  }
  .dr-build-issue-btn,
  .dr-build-issue-row {
    width: 100%;
    display: flex;
    align-items: baseline;
    gap: 6px;
    padding: 5px 7px;
    border-radius: 7px;
    border: 1px solid transparent;
    background: #18181b;
    color: #e4e4e7;
    text-align: left;
    font-size: 11px;
    box-sizing: border-box;
  }
  .dr-build-issue-btn {
    cursor: pointer;
  }
  .dr-build-issue-btn:hover {
    border-color: #3f3f46;
    background: #27272a;
  }
  .dr-build-issue-id {
    flex-shrink: 0;
    font-size: 10px;
    font-weight: 600;
    color: #fcd34d;
    font-variant-numeric: tabular-nums;
  }
  .dr-build-issue-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dr-build-foot {
    margin-top: 10px;
    padding-top: 8px;
    border-top: 1px solid #27272a;
  }
  .dr-build-tracker {
    height: 22px;
    padding: 0 8px;
    border-radius: 6px;
    border: 1px solid #3f3f46;
    background: #18181b;
    color: #e4e4e7;
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
  }
  .dr-build-tracker:hover {
    background: #27272a;
  }
  .dr-build-staged {
    padding: 8px 10px;
    border-radius: 8px;
    border: 1px solid rgba(251, 191, 36, 0.35);
    background: rgba(251, 191, 36, 0.08);
    margin-bottom: 10px;
  }
  .dr-build-sha-static {
    flex-shrink: 0;
    font-size: 11px;
    color: #d4d4d8;
    font-variant-numeric: tabular-nums;
  }
  .dr-build-restart {
    margin-top: 8px;
    width: 100%;
    height: 26px;
    border-radius: 7px;
    border: 1px solid rgba(251, 191, 36, 0.7);
    background: #fbbf24;
    color: #09090b;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }
  .dr-build-restart:hover {
    background: #fcd34d;
  }
  .dr-build-restart:disabled {
    opacity: 0.75;
  }
</style>
