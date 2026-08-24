<script lang="ts">
  import { onMount } from "svelte";
  import { EditorView } from "@codemirror/view";
  import { createEditor, enterInsert } from "$lib/editor";
  import { SessionStore } from "$lib/sessions.svelte";
  import { parseDiff, type DiffLine } from "$lib/diff";
  import { summarizeCommand } from "$lib/tools";
  import { renderMarkdown, proseClass } from "$lib/md";
  import WidgetHost from "$lib/WidgetHost.svelte";

  // Actions are structured tool calls now; agent prose is already clean.
  const cleanAgent = (t: string) => t.trim();

  // When set, the overlay hosts a vault widget (sandboxed iframe) instead of the compose UI.
  let widgetApp = $state<string | null>(null);

  const store = new SessionStore();
  const active = $derived(store.active);

  let editorEl: HTMLDivElement;
  let shellEl: HTMLDivElement;
  let transcriptEl: HTMLDivElement | undefined;
  let view: EditorView | undefined;
  let isEmpty = $state(true);
  let connected = $state(true);
  // Queries composed while offline. Held here (never sent) until reconnect, so they can be
  // seen and cancelled; flushed in order once the server is reachable again.
  // Every capture sits here until the server acks its clientId — so a green-but-dead
  // socket can't swallow text (it stays queued and resends on reconnect). `stale` items
  // are the only ones rendered while connected: a healthy ack lands in ~ms and the queue
  // never flashes; anything still here after a beat is genuinely in limbo and shows.
  let queued = $state<{ id: string; text: string; runId: string | null; stale: boolean }[]>([]);
  const visibleQueued = $derived(connected ? queued.filter((q) => q.stale) : queued);

  function enqueue(id: string, text: string, runId: string | null) {
    queued = [...queued, { id, text, runId, stale: false }];
    setTimeout(() => {
      queued = queued.map((q) => (q.id === id ? { ...q, stale: true } : q));
    }, 1200);
  }

  // Intake proposals (settle-run drafts): visible the moment the overlay shows, numbered
  // by STABLE per-session slots — approving ⌘1 never renumbers the rest. A done slot
  // keeps its number as an inline receipt (✓ / –) until the next summon rebuilds the
  // list. ⌘1–9 applies (fresh, server-side), ⌘⇧1–9 declines; the editor keeps focus.
  let proposals = $state<{ id: string; intent: string; source: string }[]>([]);
  let slots = $state<{ id: string; intent: string; source: string; done?: "applied" | "declined" }[]>([]);

  function rebuildSlots() {
    slots = proposals.slice(0, 9).map((p) => ({ ...p }));
  }
  /** New proposals append to the end; existing slots never reorder or vanish mid-session. */
  function syncSlots() {
    const known = new Set(slots.map((s) => s.id));
    const add = proposals.filter((p) => !known.has(p.id));
    if (add.length && slots.length < 9) slots = [...slots, ...add.slice(0, 9 - slots.length).map((p) => ({ ...p }))];
  }

  function actOnSlot(n: number, decline: boolean) {
    const s = slots[n - 1];
    if (!s || s.done) return;
    if (decline) window.noteAgent.declineProposal(s.id);
    else window.noteAgent.approveProposal(s.id);
    slots = slots.map((x) => (x.id === s.id ? { ...x, done: decline ? "declined" : "applied" } : x));
    proposals = proposals.filter((x) => x.id !== s.id); // server broadcast confirms
  }

  function onProposalKeys(e: KeyboardEvent) {
    if (!e.metaKey || e.ctrlKey || e.altKey) return;
    if (!/^[1-9]$/.test(e.key)) return;
    if (!slots.length) return;
    e.preventDefault();
    e.stopPropagation();
    actOnSlot(Number(e.key), e.shiftKey);
  }

  function reportHeight() {
    requestAnimationFrame(() => {
      const h = Math.min(shellEl.getBoundingClientRect().height, 520);
      window.noteAgent.resize(h);
    });
  }
  function scrollBottom() {
    requestAnimationFrame(() => {
      if (transcriptEl) transcriptEl.scrollTop = transcriptEl.scrollHeight;
    });
  }
  function focusEditor() {
    view?.focus();
    if (view) enterInsert(view);
  }

  function clearEditor() {
    view?.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "" } });
    isEmpty = true;
  }

  function submit(text: string) {
    const id = crypto.randomUUID();
    const runId = store.activeId;
    enqueue(id, text, runId); // held until the server's ack removes it
    if (runId) {
      window.noteAgent.followUp(runId, text, id);
    } else if (connected) {
      store.pendingNew = true;
      window.noteAgent.submit(text, undefined, id);
    }
    // Offline new-session captures just wait in the queue; reconnect sends them.
    clearEditor();
  }

  function cancelQueued(id: string) {
    queued = queued.filter((q) => q.id !== id);
    focusEditor();
  }

  /** Resend everything unacked, in order, same clientIds — the server dedupes, so a
   *  message that actually landed (ack lost) never becomes a duplicate run. */
  function flushQueued() {
    for (const q of queued) {
      if (q.runId) window.noteAgent.followUp(q.runId, q.text, q.id);
      else window.noteAgent.submit(q.text, undefined, q.id);
    }
  }

  /** Empty ⌘⏎ confirms a pending action (create the proposed note). */
  function emptySubmit() {
    const a = store.active;
    if (a?.pendingAction) window.noteAgent.confirmAction(a.id);
  }

  /** Scrub session history. delta +1 = older, -1 = newer (past newest = compose). */
  function scrub(delta: number) {
    const n = store.order.length;
    if (n === 0) return;
    const idxFromEnd = store.activeId ? n - 1 - store.order.indexOf(store.activeId) : -1;
    const next = Math.max(-1, Math.min(idxFromEnd + delta, n - 1));
    store.activeId = next === -1 ? null : (store.order[n - 1 - next] ?? null);
    focusEditor();
    reportHeight();
    scrollBottom();
  }

  // Position of the active session, newest = 1.
  const histPos = $derived(active ? store.order.length - store.order.indexOf(active.id) : 0);

  onMount(() => {
    // Dev affordance: lets CDP focus a session for screenshot verification.
    (window as unknown as { __noteAgentStore?: SessionStore }).__noteAgentStore = store;

    view = createEditor(editorEl, {
      onSubmit: submit,
      onClose: () => window.noteAgent.hide(),
      onChange: () => {
        isEmpty = view!.state.doc.length === 0;
        reportHeight();
      },
      onHistoryPrev: () => scrub(1),
      onHistoryNext: () => scrub(-1),
      onEmptySubmit: emptySubmit,
    });

    window.noteAgent.onServerMessage((msg) => {
      store.apply(msg);
      reportHeight();
      scrollBottom();
    });
    window.noteAgent.onConnection((c) => {
      const reconnected = c && !connected;
      connected = c;
      if (reconnected) flushQueued();
      reportHeight();
    });
    // Delivery receipts: an acked capture is safely on the server — release it.
    window.noteAgent.onServerMessage((m) => {
      if (m.type === "ack") queued = queued.filter((q) => q.id !== m.clientId);
      if (m.type === "proposals") {
        proposals = m.items;
        syncSlots();
      }
    });
    window.addEventListener("keydown", onProposalKeys, true);
    window.noteAgent.onShowWidget((app) => {
      widgetApp = app;
      reportHeight();
    });
    window.noteAgent.onShowCompose(() => {
      store.activeId = null;
      rebuildSlots(); // fresh summon: clean numbering, done receipts cleared
      focusEditor();
      reportHeight();
    });
    window.noteAgent.onFocusSession((runId) => {
      store.activeId = runId;
      focusEditor();
      reportHeight();
      scrollBottom();
    });
    view.focus();
    reportHeight();
    return () => view?.destroy();
  });

  // Grow/scroll as the active transcript or the offline queue changes.
  $effect(() => {
    active?.events.length;
    active?.status;
    visibleQueued.length;
    slots.length;
    slots.filter((s) => s.done).length;
    reportHeight();
    scrollBottom();
  });

  const noteName = (p: string) => p.split("/").pop() ?? p;
  const statusDot = (s: string) =>
    s === "running" ? "bg-amber-400" : s === "error" ? "bg-red-400" : s === "done" ? "bg-emerald-400" : "bg-neutral-500";
  const diffClass = (t: DiffLine["type"]) =>
    t === "add"
      ? "bg-emerald-500/10 text-emerald-300"
      : t === "del"
        ? "bg-red-500/10 text-red-300"
        : t === "meta"
          ? "text-neutral-600"
          : "text-neutral-400";
</script>

<!-- Tint fills the whole window (covers any rounding gap); inner shell is measured for sizing. -->
<!-- Whole pill is a drag handle; interactive regions opt out below. -->
<div class="min-h-screen w-screen bg-black/45 font-sans [-webkit-app-region:drag]">
  <div bind:this={shellEl} class="flex max-h-[520px] flex-col">
    {#if widgetApp}
    <div class="flex items-center gap-2 px-4 pt-2 [-webkit-app-region:drag]">
      <span class="text-[11px] uppercase tracking-wide text-neutral-500">app · {widgetApp}</span>
      <button
        onclick={() => { widgetApp = null; reportHeight(); }}
        class="ml-auto rounded px-1.5 text-[13px] text-neutral-500 hover:text-neutral-200 [-webkit-app-region:no-drag]"
        title="close"
      >✕</button>
    </div>
    <WidgetHost app={widgetApp} />
    {/if}
    <!-- Kept mounted (display:contents) so the editor survives opening/closing a widget. -->
    <div style:display={widgetApp ? "none" : "contents"}>
    {#if active}
    <div bind:this={transcriptEl} class="min-h-0 flex-1 overflow-y-auto px-4 pb-2 pt-3 text-[13px] [-webkit-app-region:no-drag]">
      <div class="mb-2 flex items-center gap-2 text-[11px] uppercase tracking-wide text-neutral-500">
        <span class="h-1.5 w-1.5 rounded-full {statusDot(active.status)}"></span>
        <span class="text-neutral-400">{noteName(active.notePath)}</span>
        <span>· {active.status}</span>
        <span class="ml-auto tabular-nums text-neutral-600">{histPos} / {store.order.length}</span>
      </div>

      {#each active.events as e, i (i)}
        {#if e.kind === "user_message"}
          <div class="mb-1 mt-3 font-medium text-neutral-100">{e.text}</div>
        {:else if e.kind === "agent_message"}
          {#if cleanAgent(e.text ?? "")}
            <div class="mb-1 text-neutral-300 {proseClass}">{@html renderMarkdown(cleanAgent(e.text ?? ""))}</div>
          {/if}
        {:else if e.kind === "command"}
          {#if e.phase !== "started"}
            <div class="mb-0.5 flex items-center gap-2 text-[12px] text-neutral-500">
              <span class="text-neutral-600">⎯</span>
              <span class="truncate">{summarizeCommand(e.command ?? [])}</span>
            </div>
          {/if}
        {:else if e.kind === "file_change"}
          <div class="mb-0.5 flex items-center gap-2 text-[12px] text-neutral-500">
            <span class="text-neutral-600">✎</span>
            <span>edit {(e.paths ?? []).join(", ")}</span>
          </div>
        {:else if e.kind === "diff"}
          <div class="my-1.5 overflow-hidden rounded-md border border-white/10">
            {#each parseDiff(e.text ?? "") as dl}
              <div class="whitespace-pre-wrap px-2 py-px text-[12px] leading-snug {diffClass(dl.type)}">{dl.text}</div>
            {/each}
          </div>
        {:else if e.kind === "notify"}
          <div class="my-1.5 rounded-lg border border-sky-400/30 bg-sky-400/10 p-3">
            <div class="text-[14px] text-neutral-100">{e.text}</div>
            {#if e.suggestions?.length}
              <div class="mt-2 flex flex-wrap gap-2">
                {#each e.suggestions as s}
                  <button
                    onclick={() => active && window.noteAgent.followUp(active.id, s)}
                    class="rounded-full bg-white/10 px-2.5 py-1 text-[12px] text-neutral-200 hover:bg-white/20 [-webkit-app-region:no-drag]"
                  >
                    {s}
                  </button>
                {/each}
              </div>
            {/if}
          </div>
        {:else if e.kind === "info"}
          <div class="mb-0.5 text-[12px] text-neutral-500">{e.text}</div>
        {/if}
      {/each}

      {#if active.status === "running"}
        <div class="mt-1 animate-pulse text-neutral-500">working…</div>
      {/if}
      {#if active.error}
        <div class="mt-1 text-red-400">{active.error}</div>
      {/if}

      {#if active.pendingAction}
        <div class="mt-2 rounded-lg border border-amber-400/30 bg-amber-400/10 p-3">
          {#if active.pendingAction.kind === "create_note"}
            <div class="text-[13px] text-neutral-100">
              Create <span class="font-semibold">{active.pendingAction.path}</span>
            </div>
            <div class="text-[12px] text-neutral-400">“{active.pendingAction.title}”</div>
          {:else if active.pendingAction.kind === "move_note"}
            <div class="text-[13px] text-neutral-100">Move</div>
            <div class="text-[12px] text-neutral-400">
              <span class="text-neutral-300">{active.pendingAction.from}</span>
              → <span class="font-semibold text-neutral-200">{active.pendingAction.to}</span>
            </div>
          {:else if active.pendingAction.kind === "create_spec"}
            <div class="text-[13px] text-neutral-100">
              New spec <span class="font-semibold">{active.pendingAction.path}</span>
            </div>
            <div class="text-[12px] text-neutral-400">{active.pendingAction.summary}</div>
          {/if}
          <div class="mt-2 flex items-center gap-3">
            <button
              onclick={() => window.noteAgent.confirmAction(active!.id)}
              class="rounded-md bg-emerald-500/90 px-2.5 py-1 text-[12px] font-medium text-white [-webkit-app-region:no-drag]"
            >
              {active.pendingAction.kind === "move_note"
                ? "Move & open"
                : active.pendingAction.kind === "create_spec"
                  ? "Create & schedule"
                  : "Create & open"}
            </button>
            <span class="text-[11px] text-neutral-500">⌘⏎ to confirm · type to adjust</span>
          </div>
        </div>
      {/if}
    </div>
  {/if}

  <div
    class="flex items-start gap-3 px-4 py-2.5 [-webkit-app-region:drag] {active ? 'border-t border-white/10' : ''}"
  >
    <div
      class="mt-[7px] h-2 w-2 shrink-0 rounded-full {connected ? 'bg-emerald-400/90' : 'bg-amber-400/80'}"
      title={connected ? "connected" : "offline — queries will queue and send on reconnect"}
    ></div>
    <div class="relative min-w-0 flex-1 [-webkit-app-region:no-drag]">
      {#if isEmpty}
        <div
          class="pointer-events-none absolute left-[6px] top-0 z-0 flex select-none gap-3 text-[15px] leading-[1.55] text-neutral-300"
        >
          <span>{active ? "Reply to continue…" : "Command…"}</span>
          <span class="text-neutral-400">⌘⏎ {active ? "· " : "send · "}⌘↑ history · ⇧⎋ close</span>
        </div>
      {/if}
      <div bind:this={editorEl} class="relative z-10"></div>
    </div>
  </div>

  {#if slots.length}
    <div class="border-t border-white/10 px-4 py-2 [-webkit-app-region:no-drag]">
      <div class="mb-1 flex items-center gap-2 text-[11px] uppercase tracking-wide text-neutral-500">
        <span class="h-1.5 w-1.5 rounded-full bg-sky-400/70"></span>
        proposed · ⌘n add · ⌘⇧n skip
      </div>
      {#each slots as s, i (s.id)}
        <div class="flex items-center gap-2 py-0.5 text-[13px] {s.done ? 'text-neutral-600' : 'text-neutral-300'}">
          <span class="shrink-0 tabular-nums {s.done === 'applied' ? 'text-emerald-400/90' : 'text-neutral-600'}">
            {s.done === "applied" ? "✓" : s.done === "declined" ? "–" : `⌘${i + 1}`}
          </span>
          <span class="min-w-0 flex-1 truncate">{s.intent}</span>
          <span class="shrink-0 text-[11px] text-neutral-700">{s.source}</span>
        </div>
      {/each}
    </div>
  {/if}

  {#if visibleQueued.length}
    <div class="border-t border-white/10 px-4 py-2 [-webkit-app-region:no-drag]">
      <div class="mb-1 flex items-center gap-2 text-[11px] uppercase tracking-wide text-amber-400/80">
        <span class="h-1.5 w-1.5 rounded-full bg-amber-400/80"></span>
        {connected ? "unconfirmed" : "offline"} · {visibleQueued.length} queued
      </div>
      {#each visibleQueued as q (q.id)}
        <div class="flex items-center gap-2 py-0.5 text-[13px] text-neutral-300">
          <span class="text-neutral-600">⋯</span>
          <span class="min-w-0 flex-1 truncate">{q.text}</span>
          <button
            onclick={() => cancelQueued(q.id)}
            class="shrink-0 rounded px-1.5 text-[13px] text-neutral-500 hover:text-red-300"
            title="cancel"
          >
            ✕
          </button>
        </div>
      {/each}
    </div>
  {/if}
  </div>

  <!-- The pill's chin: grab room along the bottom edge with a whisper of a gradient so
       the base reads as intentional mass, not missing padding. Still just drag surface —
       no marked handle (the honest affordance stays "grab anywhere that isn't content"). -->
  <div
    class="h-5 shrink-0 bg-gradient-to-b from-transparent to-white/[0.09] [-webkit-app-region:drag]"
  ></div>
  </div>
</div>
