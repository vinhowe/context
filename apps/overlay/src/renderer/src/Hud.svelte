<script lang="ts">
  // The threads HUD (docs/threads.md): a read-only, click-through glass pane showing the stack —
  // parent chain, the current thread with its resumption cue, waits with a live countdown,
  // parked threads dimmed. Fed by the same `threads.state` push as the pill. Renders nothing
  // (and asks main to hide the window) when no thread is live.
  import { onMount } from "svelte";
  import type { ThreadsState, Thread } from "@note-agent/shared";
  import { track } from "$lib/track";

  let ts = $state<ThreadsState>({ threads: [], current: null, day: "" });
  let now = $state(Date.now());
  let moveMode = $state(false);
  let rootEl: HTMLDivElement | undefined;

  const current = $derived(ts.threads.find((t) => t.name === ts.current) ?? null);
  /** Ancestors of the current thread (nearest first), resolved among live threads. */
  const chain = $derived.by((): Thread[] => {
    const out: Thread[] = [];
    let p = current?.parent ?? null;
    while (p && out.length < 3) {
      const want = p.toLowerCase();
      const t = ts.threads.find((x) => x.name.toLowerCase() === want);
      if (!t) break;
      out.push(t);
      p = t.parent;
    }
    return out.reverse(); // root first
  });
  const others = $derived(ts.threads.filter((t) => t !== current && !chain.includes(t)).slice(0, 5));

  const waitIn = (t: Thread): string => {
    if (!t.wait?.until) return "";
    const mins = Math.ceil((Date.parse(t.wait.until) - now) / 60_000);
    return mins <= 0
      ? "overdue"
      : mins < 60
        ? `${mins}m`
        : `${Math.floor(mins / 60)}h${mins % 60 ? `${mins % 60}m` : ""}`;
  };
  const dot = (t: Thread) => (t.status === "waiting" ? "◔" : t.status === "parked" ? "○" : "●");
  const dotClass = (t: Thread) =>
    t.status === "waiting" ? "text-amber-300" : t.status === "parked" ? "text-neutral-500" : "text-emerald-400";

  function report() {
    requestAnimationFrame(() => {
      const h = rootEl ? Math.ceil(rootEl.getBoundingClientRect().height) : 0;
      window.noteAgent.hudResize(h, ts.threads.length === 0);
    });
  }

  onMount(() => {
    window.noteAgent.onServerMessage((m) => {
      if (m.type === "threads.state") ts = m.state;
    });
    window.noteAgent.onHudMode((move) => (moveMode = move));
    void window.noteAgent.threadOp("get").then((r) => {
      if (r.state) ts = r.state;
    });
    const tick = setInterval(() => (now = Date.now()), 15_000);
    return () => clearInterval(tick);
  });

  $effect(() => {
    track(ts.threads.length, ts.current, moveMode);
    report();
  });
</script>

<!-- Glass: readable over anything, never solid. In move mode it turns into a draggable card. -->
<div
  bind:this={rootEl}
  class="w-[340px] select-none rounded-lg px-3 py-2 font-sans text-[12px] leading-[1.45] text-neutral-200
    {moveMode ? 'border border-sky-400/60 bg-neutral-900/85' : 'bg-black/35'}"
  style="text-shadow: 0 1px 2px rgba(0,0,0,.85); {moveMode ? '-webkit-app-region: drag;' : ''}"
>
  {#if ts.threads.length}
    {#each chain as t (t.slug + t.startedDay)}
      <div class="flex items-center gap-1.5 text-neutral-500">
        <span class={dotClass(t)}>{dot(t)}</span>
        <span class="truncate">{t.name}</span>
      </div>
    {/each}
    {#if current}
      <div class="flex items-center gap-1.5 {chain.length ? 'pl-3' : ''}">
        <span class={dotClass(current)}>{dot(current)}</span>
        <span class="truncate font-medium text-neutral-50">{current.name}</span>
        {#if current.wait}
          <span class="shrink-0 text-amber-200/90"
            >~{current.wait.what}{waitIn(current) ? ` ${waitIn(current)}` : ""}</span
          >
        {/if}
      </div>
      {#if current.cue}
        <div class="truncate text-neutral-300 {chain.length ? 'pl-7' : 'pl-4'}">{current.cue}</div>
      {/if}
    {/if}
    {#if others.length}
      <div class="mt-1 border-t border-white/10 pt-1">
        {#each others as t (t.slug + t.startedDay)}
          <div class="flex items-center gap-1.5 {t.status === 'parked' ? 'text-neutral-500' : 'text-neutral-400'}">
            <span class={dotClass(t)}>{dot(t)}</span>
            <span class="shrink-0 truncate">{t.name}</span>
            {#if t.wait}
              <span class="shrink-0 text-amber-200/70">~{t.wait.what}{waitIn(t) ? ` ${waitIn(t)}` : ""}</span>
            {:else if t.cue}
              <span class="min-w-0 truncate text-neutral-500">· {t.cue}</span>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
    {#if moveMode}
      <div class="mt-1 text-[11px] text-sky-300/80">drag to place · ⌥⇧H done</div>
    {/if}
  {:else if moveMode}
    <div class="text-neutral-400">threads HUD — drag to place · ⌥⇧H done</div>
  {/if}
</div>
