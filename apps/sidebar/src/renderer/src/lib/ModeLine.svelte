<script lang="ts">
  // Floating status companions around the breathing Composer pod:
  //   part="toast": `:command` pod, Canvas-style inverted transient message toast, or pending key chord.
  //   part="rail":  whisper borderless micro-rail below the pod for ambient telemetry (unfiled count,
  //                 AX warning, loading, dock/float toggle, and help trigger).
  import { Copy } from "@context/dev-review";
  import { copyPlain } from "./copy";
  import { store } from "./store.svelte";
  import { tally } from "./tally";
  import { setLayout, toggleHelp, ui } from "./ui.svelte";
  import { toggleThreads, view } from "./view.svelte";
  import CommandLine from "./CommandLine.svelte";
  import Rich from "./Rich.svelte";

  const { part }: { part: "toast" | "rail" } = $props();

  const saying = $derived(!!ui.message);
  const showToast = $derived(part === "toast" && (ui.overlay?.kind === "command" || saying || !!ui.pending));
  const showRail = $derived(
    part === "rail" &&
      (!!(view.unfiledCount && !view.threadsView && !saying && !ui.bare) ||
        !!(ui.status?.native && !ui.status.trusted) ||
        !store.ready ||
        (!saying && !ui.bare)),
  );
</script>

{#if showToast}
  {#if ui.overlay?.kind === "command"}
    <div class="surface-pod pointer-events-auto rounded-pod border px-2.5 py-1.5 text-xs">
      <CommandLine />
    </div>
  {:else}
    <div
      class="surface-pod-inverted pointer-events-auto flex items-center gap-2 rounded-pod px-3 py-1.5 text-xs leading-snug"
    >
      {#if ui.message}
        <span
          class="min-w-0 flex-1 break-words whitespace-normal {ui.message.tone === 'warn'
            ? 'text-amber-300 dark:text-amber-700'
            : ''}"
        >
          <Rich text={ui.message.text} />
        </span>
      {/if}
      {#if ui.pending}<span class="shrink-0 font-mono text-2xs font-semibold">{ui.pending}</span>{/if}
    </div>
  {/if}
{/if}

{#if showRail}
  <div class="pointer-events-auto flex items-center gap-2 px-2 text-3xs whitespace-nowrap text-muted-foreground/75">
    {#if view.unfiledCount && !view.threadsView && !saying && !ui.bare}
      <button
        type="button"
        class="hover:text-foreground"
        title={copyPlain("sidebar.mode.unfiled_title")}
        use:tally={"threads.view"}
        onclick={toggleThreads}
      >
        <Copy id="sidebar.mode.unfiled" params={{ count: view.unfiledCount }} />
      </button>
    {/if}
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
    <span class="flex-1"></span>
    {#if !saying && !ui.bare}
      {#if !ui.inContextWindow}
        <button
          type="button"
          class="hover:text-foreground"
          title={copyPlain("sidebar.mode.dock_title")}
          use:tally={"window.dock"}
          onclick={() => void setLayout({ pinned: !ui.status?.pinned })}
        >
          <Copy id="sidebar.mode.dock" variant={ui.status?.pinned ? "docked" : "floating"} />
        </button>
      {/if}
      <button
        type="button"
        class="font-semibold hover:text-foreground"
        title={copyPlain("sidebar.mode.help_title")}
        use:tally={"help"}
        onclick={toggleHelp}
      >
        ?
      </button>
    {/if}
  </div>
{/if}
