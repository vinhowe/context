<script lang="ts">
  // The mode line: the mode (or, without the keyboard, how to get it; "plain" while writing with
  // markdown as typed, :plain), messages (between them, a quiet note when the thread you're in is
  // past today's limit), a key sequence in progress, entries in no thread, Accessibility and sync
  // status, docked or floating, and help. The : line takes its place while open (the / filter is
  // at the top of the log: FilterBar.svelte). In a pane of Context's side panel (ui.bare), only
  // what's the pane's: the mode, messages, keys and sync.
  import { Copy } from "@context/dev-review";
  import type { SyncStatus } from "$shared/ipc";
  import { agentsState, toggleAgents } from "./agents.svelte";
  import { copyPlain } from "./copy";
  import { editing } from "./mdmode.svelte";
  import { outline } from "./selection.svelte";
  import { store } from "./store.svelte";
  import { tally } from "./tally";
  import { ago } from "./time";
  import { setLayout, toggleHelp, ui } from "./ui.svelte";
  import { toggleThreads, view } from "./view.svelte";
  import CommandLine from "./CommandLine.svelte";
  import Keys from "./Keys.svelte";
  import Rich from "./Rich.svelte";
  import Bot from "@lucide/svelte/icons/bot";
  import Cloud from "@lucide/svelte/icons/cloud";
  import CloudOff from "@lucide/svelte/icons/cloud-off";

  type ModeVariant =
    "command" | "filter" | "switcher" | "cycle" | "help" | "names" | "insert" | "edit" | "write" | "visual" | "normal";

  function modeOf(): ModeVariant {
    if (ui.overlay) return ui.overlay.kind;
    if (ui.editing) return ui.vimMode === "insert" ? "insert" : "edit";
    if (ui.composerFocused) return ui.vimMode === "insert" ? "insert" : "write";
    return outline.range.size ? "visual" : "normal";
  }

  /** Sync, in a word: quiet when all is well, amber when this device is cut off. */
  function syncTitle(s: SyncStatus, now: number): string {
    const waiting = s.pending
      ? copyPlain("sidebar.sync.waiting", { count: s.pending }, "count")
      : copyPlain("sidebar.sync.waiting", undefined, "none");
    const hub = "neutron";
    if (s.state === "online") {
      return s.pending
        ? copyPlain("sidebar.sync.online", { count: s.pending, hub }, "sending")
        : copyPlain("sidebar.sync.online", { hub }, "synced");
    }
    if (s.state === "connecting") return copyPlain("sidebar.sync.connecting", { hub, waiting });
    const heard = s.lastSync ? ago(s.lastSync, now) : null;
    if (!heard) return copyPlain("sidebar.sync.offline", { waiting }, "never");
    return heard === "now"
      ? copyPlain("sidebar.sync.offline", { waiting }, "now")
      : copyPlain("sidebar.sync.offline", { waiting, ago: heard }, "ago");
  }

  const mode = $derived(modeOf());
  const modeTone = $derived(
    mode === "normal"
      ? "bg-muted text-foreground/80"
      : mode === "insert"
        ? "bg-primary text-primary-foreground"
        : "bg-accent text-primary",
  );
  const sync = $derived(store.sync);
  /** A message is showing: what's routine steps aside for it. */
  const saying = $derived(!!ui.message);
</script>

<!-- One line; a message that doesn't fit wraps onto a second rather than being cut off, and while
     one shows, what's routine (no thread, docked, ?) steps aside for it. -->
<div
  class="flex min-h-5 shrink-0 items-center gap-1.5 overflow-hidden border-t border-border px-1.5 text-[0.625rem] whitespace-nowrap text-muted-foreground"
>
  {#if ui.overlay?.kind === "command"}
    <CommandLine />
  {:else}
    {#if ui.windowFocused}
      <span class="rounded-sm px-1 font-semibold tracking-wide {modeTone}"
        ><Copy id="sidebar.mode.badge" variant={mode} /></span
      >
      {#if editing.plain && (ui.editing !== null || ui.composerFocused)}
        <span class="rounded-sm bg-muted px-1" title={copyPlain("sidebar.mode.plain_title")}
          ><Copy id="sidebar.mode.plain" /></span
        >
      {/if}
    {/if}
    <span
      class="min-w-0 flex-1 py-0.5 leading-snug break-words whitespace-normal {ui.message?.tone === 'warn'
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-foreground/80'}"
      >{#if ui.message}<Rich text={ui.message.text} />{/if}</span
    >
    {#if ui.pending}<span class="text-foreground">{ui.pending}</span>{/if}
    {#if view.unfiledCount && !view.threadsView && !saying && !ui.bare}
      <button
        class="text-muted-foreground hover:text-foreground"
        title={copyPlain("sidebar.mode.unfiled_title")}
        use:tally={"threads.view"}
        onclick={toggleThreads}><Copy id="sidebar.mode.unfiled" params={{ count: view.unfiledCount }} /></button
      >
    {/if}
    {#if ui.status && ui.status.native && !ui.status.trusted}
      <span class="text-amber-600 dark:text-amber-400" title={copyPlain("sidebar.mode.ax_off_title")}
        ><Copy id="sidebar.mode.ax_off" /></span
      >
    {/if}
    {#if !store.ready}
      <span class="text-muted-foreground" data-loading title={copyPlain("sidebar.mode.loading_title")}
        ><Copy id="sidebar.mode.loading" /></span
      >
    {/if}
    {#if sync.state !== "off"}
      <span
        class="flex items-center gap-0.5 {sync.state === 'offline'
          ? 'text-amber-600 dark:text-amber-400'
          : 'text-muted-foreground/60'}"
        title={syncTitle(sync, ui.now)}
        data-pending={sync.pending || undefined}
        data-offline={sync.state === "offline" || undefined}
        >{#if sync.state === "offline"}<CloudOff class="size-3" />{:else}<Cloud
            class="size-3"
          />{/if}{#if sync.pending && sync.state !== "online"}<span class="font-plain tabular-nums">{sync.pending}</span
          >{/if}</span
      >
    {/if}
    {#if !saying && !ui.bare}
      <button
        class="flex items-center gap-0.5 hover:text-foreground {agentsState.open ? 'text-foreground' : ''}"
        title={copyPlain("sidebar.mode.agents_title")}
        use:tally={"agents.view"}
        onclick={toggleAgents}><Bot class="size-3" /><Copy id="sidebar.modeline.agents" /></button
      >
      <button
        class="hover:text-foreground"
        title={copyPlain("sidebar.mode.dock_title")}
        use:tally={"window.dock"}
        onclick={() => void setLayout({ pinned: !ui.status?.pinned })}
        ><Copy id="sidebar.mode.dock" variant={ui.status?.pinned ? "docked" : "floating"} /></button
      >
      <button title={copyPlain("sidebar.mode.help_title")} use:tally={"help"} onclick={toggleHelp}
        ><Keys keys="?" class="cursor-pointer hover:bg-accent" /></button
      >
    {/if}
  {/if}
</div>
