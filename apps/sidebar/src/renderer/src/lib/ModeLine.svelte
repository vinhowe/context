<script lang="ts">
  // The mode line: the mode (or, without the keyboard, how to get it; "plain" while writing with
  // markdown as typed, :plain), the filter on the thread on screen (or Today), where it looks and
  // how much of that it shows, messages (between them, a quiet note when the thread you're in is
  // past today's limit), a key sequence in progress, entries in no thread, Accessibility and sync
  // status, docked or floating, and help. The : and / lines take its place while open.
  import type { SyncStatus } from "$shared/ipc";
  import { startFilter } from "./filters.svelte";
  import { editing } from "./mdmode.svelte";
  import { scopeWords } from "./scope";
  import { outline } from "./selection.svelte";
  import { store } from "./store.svelte";
  import { tally } from "./tally";
  import { ago } from "./time";
  import { setLayout, toggleHelp, ui } from "./ui.svelte";
  import { toggleThreads, view } from "./view.svelte";
  import CommandLine from "./CommandLine.svelte";
  import Keys from "./Keys.svelte";
  import Rich from "./Rich.svelte";
  import Cloud from "@lucide/svelte/icons/cloud";
  import CloudOff from "@lucide/svelte/icons/cloud-off";
  import CloudUpload from "@lucide/svelte/icons/cloud-upload";

  const OVERLAY_MODE = { command: "CMD", filter: "FILTER", switcher: "FIND", cycle: "SWITCH", help: "HELP" } as const;

  function modeOf(): string {
    if (ui.overlay) return OVERLAY_MODE[ui.overlay.kind];
    if (ui.editing) return ui.vimMode === "insert" ? "INSERT" : "EDIT";
    if (ui.composerFocused) return ui.vimMode === "insert" ? "INSERT" : "WRITE";
    return outline.range.size ? "VISUAL" : "NORMAL";
  }

  /** Sync, in a word: quiet when all is well, amber when this device is cut off. */
  function syncTitle(s: SyncStatus, now: number): string {
    const waiting = s.pending ? `${s.pending} waiting to send` : "nothing waiting";
    const hub = s.server === "dev" ? "neutron's dev hub" : "neutron";
    if (s.state === "online") return s.pending ? `Sending ${s.pending} to ${hub}` : `Synced with ${hub}`;
    if (s.state === "connecting") return `Connecting to ${hub}, ${waiting}`;
    const heard = s.lastSync ? ago(s.lastSync, now) : null;
    if (!heard) return `Offline, ${waiting}`;
    return `Offline, ${waiting}, last heard from ${heard === "now" ? "just now" : `${heard} ago`}`;
  }

  const mode = $derived(modeOf());
  const modeTone = $derived(
    mode === "NORMAL"
      ? "bg-muted text-foreground/80"
      : mode === "INSERT"
        ? "bg-primary text-primary-foreground"
        : "bg-accent text-primary",
  );
  const sync = $derived(store.sync);
  /** A message (or the limit's note) is showing: what's routine steps aside for it. */
  const saying = $derived(!!ui.message || !!view.overLimit);
</script>

<!-- One line; a message that doesn't fit wraps onto a second rather than being cut off, and while
     one shows, what's routine (no thread, docked, ?) steps aside for it. -->
<div
  class="flex min-h-5 shrink-0 items-center gap-1.5 overflow-hidden border-t border-border px-1.5 text-[0.625rem] whitespace-nowrap text-muted-foreground"
>
  {#if ui.overlay?.kind === "command" || ui.overlay?.kind === "filter"}
    <CommandLine />
  {:else}
    {#if ui.windowFocused}
      <span class="rounded-sm px-1 font-semibold tracking-wide {modeTone}">{mode}</span>
      {#if editing.plain && (ui.editing !== null || ui.composerFocused)}
        <span class="rounded-sm bg-muted px-1" title="Markdown as typed (:plain again for live preview)">plain</span>
      {/if}
    {:else}
      <span
        class="flex h-4 items-center gap-1 rounded-sm bg-muted pr-1.5 pl-px font-medium whitespace-nowrap text-muted-foreground"
        ><Keys keys="right ⌘⌘" class="h-3.5 rounded-[calc(var(--radius-sm)-1px)] bg-background/60" />to come here</span
      >
    {/if}
    {#if outline.applied}
      {@const a = outline.applied}
      <button
        class="flex max-w-[65%] min-w-0 shrink-0 items-center gap-1.5 hover:text-foreground"
        title="Filtered (/ to change it)"
        use:tally={"filter.edit"}
        onclick={() => startFilter(a.deep)}
        ><span class="max-w-28 shrink-0 truncate text-foreground/80">{a.deep ? "/" : "g/"}{a.line}</span><span
          class="min-w-0 truncate">{scopeWords(view.head?.title, a.deep)}</span
        ><span class="shrink-0 whitespace-nowrap tabular-nums"
          >{outline.shownCount} of {outline.scope?.length ?? outline.topCount}</span
        ></button
      >
    {/if}
    <span
      class="min-w-0 flex-1 py-0.5 leading-snug break-words whitespace-normal {ui.message?.tone === 'warn' ||
      (!ui.message && view.overLimit)
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-foreground/80'}"
      >{#if ui.message}<Rich text={ui.message.text} />{:else if view.overLimit}{view.overLimit}{/if}</span
    >
    {#if ui.pending}<span class="text-foreground">{ui.pending}</span>{/if}
    {#if view.unfiledCount && !view.threadsView && !saying}
      <button
        class="text-muted-foreground hover:text-foreground"
        title="gt: the threads, and what's in no thread"
        use:tally={"threads.view"}
        onclick={toggleThreads}>{view.unfiledCount} in no thread</button
      >
    {/if}
    {#if ui.status && ui.status.native && !ui.status.trusted}
      <span class="text-amber-600 dark:text-amber-400" title="Grant Accessibility to Electron to keep windows clear"
        >AX off</span
      >
    {/if}
    {#if sync.server === "dev"}
      <span
        class="font-semibold text-amber-600 dark:text-amber-400"
        title="On the dev hub: nothing written here reaches the real log (:prod goes back)">dev</span
      >
    {/if}
    {#if sync.state !== "off"}
      <span
        class="flex items-center gap-0.5 {sync.state === 'offline'
          ? 'text-amber-600 dark:text-amber-400'
          : 'text-muted-foreground/60'}"
        title={syncTitle(sync, ui.now)}
        >{#if sync.state === "offline"}<CloudOff class="size-3" />{:else if sync.pending}<CloudUpload
            class="size-3"
          />{:else}<Cloud class="size-3" />{/if}{#if sync.pending}<span class="tabular-nums">{sync.pending}</span
          >{/if}</span
      >
    {/if}
    {#if !saying}
      <button
        class="hover:text-foreground"
        title="Dock to the side or float (Option-P)"
        use:tally={"window.dock"}
        onclick={() => void setLayout({ pinned: !ui.status?.pinned })}
        >{ui.status?.pinned ? "docked" : "floating"}</button
      >
      <button title="Keys (?)" use:tally={"help"} onclick={toggleHelp}
        ><Keys keys="?" class="cursor-pointer hover:bg-accent" /></button
      >
    {/if}
  {/if}
</div>
