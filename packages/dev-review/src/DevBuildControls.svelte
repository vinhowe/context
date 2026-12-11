<script lang="ts">
  import { Icon } from "@context/ui";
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
  const isReloadOnly = $derived(pendingUpdate?.reloadOnly === true);
  const actionLabelId = $derived(
    isReloadOnly
      ? restartingUpdate
        ? "dev.build.reloading"
        : "dev.build.reload"
      : restartingUpdate
        ? "dev.build.restarting"
        : "dev.build.restart",
  );
  const restartAriaLabel = $derived(
    pendingUpdate
      ? `${copyText(copyStore, isReloadOnly ? "dev.build.reload_label" : "dev.build.restart_label").text} (${[pendingUpdate.branch, pendingUpdate.sha].filter(Boolean).join(", ")})`
      : copyText(copyStore, "dev.build.restart_label").text,
  );
</script>

{#if showBuild || showRestart}
  <span class="mx-0.5 h-4 w-px shrink-0 bg-border" aria-hidden="true"></span>
{/if}

{#if showBuild}
  <button
    type="button"
    tabindex={-1}
    data-build-chip="true"
    aria-expanded={open}
    aria-label="Build info ({buildInfoText})"
    class="inline-flex h-6.5 cursor-pointer touch-none items-center gap-1 rounded-full border px-2 text-2xs font-medium tabular-nums {showRestart
      ? 'max-w-21'
      : 'max-w-30'} {open
      ? 'border-border bg-accent text-accent-foreground'
      : buildOffMain
        ? 'border-warning/40 bg-warning/15 text-warning hover:bg-warning/25'
        : 'border-transparent bg-transparent text-muted-foreground hover:bg-accent hover:text-accent-foreground'}"
    onclick={onToggleBuild}
  >
    <span class="truncate">{buildLabel}</span>
    {#if dirty}
      <span class="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true"></span>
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
    class="inline-flex h-6.5 shrink-0 cursor-pointer touch-none items-center gap-1 rounded-full border border-warning/70 bg-warning px-2 text-2xs font-semibold text-primary-foreground hover:bg-warning/90 disabled:opacity-75"
    onclick={onRestartUpdate}
  >
    <Icon
      name="refresh"
      size={12}
      strokeWidth={1.7}
      class={restartingUpdate ? "animate-spin motion-reduce:animate-none" : ""}
    />
    <Copy id={actionLabelId} />
  </button>
{/if}
