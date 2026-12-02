<script lang="ts">
  import Copy from "./Copy.svelte";
  import { copyText } from "./copy-ref.ts";
  import { getCopyStore } from "./copy-store.svelte";
  import type { ReviewPendingUpdate } from "./transport.ts";

  interface Props {
    branch?: string | undefined;
    commit?: string | undefined;
    dirty?: boolean | undefined;
    open?: boolean | undefined;
    pendingUpdate?: ReviewPendingUpdate | null | undefined;
    restartingUpdate?: boolean | undefined;
    onToggleBuild?: (() => void) | undefined;
    onRestartUpdate?: (() => void) | undefined;
  }

  const {
    branch,
    commit,
    dirty = false,
    open = false,
    pendingUpdate = null,
    restartingUpdate = false,
    onToggleBuild,
    onRestartUpdate,
  }: Props = $props();

  const copyStore = getCopyStore();
  const shortSha = $derived(commit ? commit.slice(0, 7) : "");
  const buildLabel = $derived(branch ?? shortSha);
  const buildOffMain = $derived(Boolean(dirty || (branch && branch !== "main")));
  const buildInfoText = $derived([branch, shortSha, dirty ? "dirty" : ""].filter(Boolean).join(", ") || "Build info");
  const showBuild = $derived(Boolean(buildLabel && onToggleBuild));
  const showRestart = $derived(Boolean(pendingUpdate && onRestartUpdate));
  const restartAriaLabel = $derived(
    pendingUpdate
      ? `${copyText(copyStore, "dev.build.restart_label").text} (${[pendingUpdate.branch, pendingUpdate.sha].filter(Boolean).join(", ")})`
      : copyText(copyStore, "dev.build.restart_label").text,
  );
</script>

{#if showBuild || showRestart}
  <span class="dr-divider" aria-hidden="true"></span>
{/if}

{#if showBuild}
  <button
    type="button"
    tabindex={-1}
    data-build-chip="true"
    aria-expanded={open}
    aria-label="Build info ({buildInfoText})"
    class="dr-build-chip {buildOffMain ? 'dr-build-chip-branch' : ''} {open ? 'dr-build-chip-open' : ''} {showRestart
      ? 'dr-build-chip-compact'
      : ''}"
    onclick={onToggleBuild}
  >
    <span class="dr-build-chip-label">{buildLabel}</span>
    {#if dirty}
      <span class="dr-build-dirty-dot" aria-hidden="true"></span>
    {/if}
  </button>
{/if}

{#if showRestart}
  <button
    type="button"
    tabindex={-1}
    data-update-bubble="true"
    disabled={restartingUpdate}
    aria-label={restartAriaLabel}
    class="dr-restart-btn"
    onclick={onRestartUpdate}
  >
    <svg
      viewBox="0 0 16 16"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      stroke-width="1.7"
      class={restartingUpdate ? "dr-spin" : ""}
    >
      <path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.7M13.5 2.5v3h-3" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
    <Copy id={restartingUpdate ? "dev.build.restarting" : "dev.build.restart"} />
  </button>
{/if}

<style>
  .dr-divider {
    width: 1px;
    height: 16px;
    margin: 0 2px;
    background: #27272a;
    flex-shrink: 0;
  }
  .dr-build-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 26px;
    max-width: 120px;
    padding: 0 8px;
    border-radius: 9999px;
    border: 1px solid transparent;
    background: transparent;
    color: #a1a1aa;
    font-size: 11px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
    touch-action: none;
  }
  .dr-build-chip:hover {
    background: #27272a;
    color: #f4f4f5;
  }
  .dr-build-chip-branch {
    border-color: rgba(251, 191, 36, 0.42);
    background: rgba(251, 191, 36, 0.12);
    color: #fcd34d;
  }
  .dr-build-chip-branch:hover {
    background: rgba(251, 191, 36, 0.22);
    color: #fde68a;
  }
  .dr-build-chip-open {
    border-color: #52525b;
    background: #27272a;
    color: #fafafa;
  }
  .dr-build-chip-compact {
    max-width: 84px;
  }
  .dr-build-chip-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dr-build-dirty-dot {
    width: 5px;
    height: 5px;
    border-radius: 9999px;
    background: #fbbf24;
    flex-shrink: 0;
  }
  .dr-restart-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 26px;
    padding: 0 9px;
    border-radius: 9999px;
    border: 1px solid rgba(251, 191, 36, 0.7);
    background: #fbbf24;
    color: #09090b;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    touch-action: none;
    flex-shrink: 0;
  }
  .dr-restart-btn:hover {
    background: #fcd34d;
  }
  .dr-restart-btn:disabled {
    opacity: 0.75;
  }
  .dr-spin {
    animation: dr-spin 0.9s linear infinite;
  }
  @keyframes dr-spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .dr-spin {
      animation: none;
    }
  }
</style>
