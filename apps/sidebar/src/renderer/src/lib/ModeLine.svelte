<script lang="ts">
  // Two-tier status companions around the breathing Composer pod:
  //   part="toast": overlaid above the composer (`bottom-full mb-2`, zero layout shift) for `:command`
  //                 and high-signal destructive/undoable mutations (with clickable Undo button) or errors.
  //   part="rail":  fixed-height (`h-5`) whisper bar below the composer that NEVER drops out or bounces.
  //                 Left slot shows quiet navigation echoes, pending chords, AX/loading state; right slot
  //                 stays pinned (`docked`, `?`).
  import { Icon, Tooltip } from "@context/ui";
  import { Copy } from "@context/dev-review";
  import { undoRedo } from "./changes";
  import { copyPlain } from "./copy";
  import { store } from "./store.svelte";
  import { tally } from "./tally";
  import { setLayout, toggleHelp, ui } from "./ui.svelte";
  import CommandLine from "./CommandLine.svelte";
  import Rich from "./Rich.svelte";

  const { part }: { part: "toast" | "rail" } = $props();

  const activeToast = $derived(ui.message?.toast ? ui.message : null);
  const quietEcho = $derived(ui.message && !ui.message.toast ? ui.message : null);
  const showToastOverlay = $derived(part === "toast" && (ui.overlay?.kind === "command" || activeToast !== null));
</script>

{#if showToastOverlay}
  <div class="pointer-events-none absolute inset-x-0 bottom-full mb-2 flex justify-center">
    {#if ui.overlay?.kind === "command"}
      <div
        class="surface-pod pointer-events-auto flex w-full items-center gap-0.5 rounded-pod border px-2.5 py-1.5 text-xs"
      >
        <CommandLine />
      </div>
    {:else if activeToast}
      <div
        role="status"
        data-surface="pod"
        class="surface-pod pointer-events-auto inline-flex h-8 max-w-full items-center gap-1.5 rounded-pod border text-xs font-medium text-foreground select-none {activeToast.undo
          ? 'pr-1 pl-3'
          : 'px-3'}"
      >
        {#if activeToast.tone === "warn"}
          <Icon name="alert-triangle" class="size-3.5 shrink-0 text-warning" />
        {/if}
        <span class="min-w-0 truncate py-0.5 leading-normal">
          <Rich text={activeToast.text} />
        </span>
        {#if activeToast.undo}
          <Tooltip label={copyPlain("sidebar.toast.undo")} shortcut="u" side="top" align="end">
            <button
              type="button"
              class="ui-trim ml-1 inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-pod-control border border-pod-border bg-(--color-pod-hover) px-2 text-2xs font-medium text-foreground transition-colors hover:bg-accent"
              onclick={() => void undoRedo("undo")}
            >
              <Icon name="rotate-ccw" class="size-3 shrink-0" />
              <span><Copy id="sidebar.toast.undo" /></span>
            </button>
          </Tooltip>
        {/if}
      </div>
    {/if}
  </div>
{/if}

{#if part === "rail" && (!ui.bare || Boolean(quietEcho) || Boolean(ui.pending) || !store.ready)}
  <div
    class="pointer-events-auto flex h-5 items-center gap-2 px-1.5 text-3xs whitespace-nowrap text-muted-foreground/75"
  >
    <div class="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
      {#if quietEcho}
        <span
          class="min-w-0 truncate py-0.5 leading-normal {quietEcho.tone === 'warn'
            ? 'text-amber-600 dark:text-amber-400'
            : 'text-foreground/80'}"
        >
          <Rich text={quietEcho.text} />
        </span>
      {:else if ui.pending}
        <span class="font-mono font-semibold text-foreground">{ui.pending}</span>
      {:else}
        {#if ui.status && ui.status.native && !ui.status.trusted}
          <span class="text-amber-600 dark:text-amber-400" title={copyPlain("sidebar.mode.ax_off_title")}>
            <Copy id="sidebar.mode.ax_off" />
          </span>
        {/if}
        {#if !store.ready}
          <span data-loading title={copyPlain("sidebar.mode.loading_title")}>
            <Copy id="sidebar.mode.loading" />
          </span>
        {/if}
      {/if}
    </div>

    {#if !ui.bare}
      <div class="flex shrink-0 items-center gap-2">
        {#if !ui.inContextWindow}
          <Tooltip label={copyPlain("sidebar.mode.dock_title")} shortcut="⌥P" side="top" align="end">
            <button
              type="button"
              aria-label={copyPlain("sidebar.mode.dock_title")}
              class="hover:text-foreground"
              use:tally={"window.dock"}
              onclick={() => void setLayout({ pinned: !ui.status?.pinned })}
            >
              <Copy id="sidebar.mode.dock" variant={ui.status?.pinned ? "docked" : "floating"} />
            </button>
          </Tooltip>
        {/if}
        <Tooltip label={copyPlain("sidebar.mode.help_title")} shortcut="?" side="top" align="end">
          <button
            type="button"
            aria-label={copyPlain("sidebar.mode.help_title")}
            class="font-semibold hover:text-foreground"
            use:tally={"help"}
            onclick={toggleHelp}
          >
            ?
          </button>
        </Tooltip>
      </div>
    {/if}
  </div>
{/if}
