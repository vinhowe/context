<script lang="ts">
  import { onMount } from "svelte";
  import { type EditorView } from "@codemirror/view";
  import { createEditor, enterInsert, setDoc } from "$lib/editor";
  import { fuzzyScore, type ThreadsState, type Thread, type ThreadOp } from "@note-agent/shared";
  import { SessionStore } from "$lib/sessions.svelte";
  import { parseDiff, type DiffLine } from "$lib/diff";
  import { summarizeCommand } from "$lib/tools";
  import { renderMarkdown, proseClass } from "$lib/md";
  import WidgetHost from "$lib/WidgetHost.svelte";
  import Kbd from "$lib/Kbd.svelte";
  import { installScrollDrag } from "$lib/scrollDrag";
  import { track } from "$lib/track";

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

  // ---- Threads (docs/threads.md): `>` flips the bar into thread mode. Deterministic ops,
  // no LLM; bare text is a resumption cue, marks are ~ + @ x z. Plain Enter submits.
  let docText = $state("");
  let threadsState = $state<ThreadsState>({ threads: [], current: null, day: "" });
  let threadError = $state<string | null>(null);
  let threadBusy = $state(false);
  let paletteSel = $state(0);
  const threadMode = $derived(docText.startsWith(">"));
  const threadBody = $derived(threadMode ? docText.slice(1).replace(/^\s+/, "") : "");
  const currentThread = $derived(threadsState.threads.find((t) => t.name === threadsState.current) ?? null);
  /** Palette query: "" (empty body → whole list), text after @ or +, or null (a cue is being typed). */
  const paletteQuery = $derived.by(() => {
    if (!threadMode) return null;
    const b = threadBody;
    if (b === "") return "";
    if (b.startsWith("@") || b.startsWith("+")) return b.slice(1).trim();
    return null;
  });
  const paletteItems = $derived.by((): Thread[] => {
    if (paletteQuery === null) return [];
    const items = threadsState.threads;
    if (!paletteQuery) return items;
    return items
      .map((t) => ({ t, s: fuzzyScore(paletteQuery, t.name) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .map((x) => x.t);
  });
  $effect(() => {
    track(paletteItems.length);
    paletteSel = 0;
  });

  function parseThreadInput(body: string): { op: ThreadOp; text: string } | null {
    const b = body.trim();
    if (b === "") return null;
    if (b === "x") return { op: "done", text: "" };
    if (b === "z") return { op: "park", text: "" };
    if (b.startsWith("~")) return { op: "wait", text: b.slice(1) };
    if (b.startsWith("+")) return { op: "new", text: b.slice(1) };
    if (b.startsWith("@")) return { op: "go", text: b.slice(1) };
    return { op: "cue", text: b };
  }

  async function threadSubmit(): Promise<void> {
    if (threadBusy) return;
    const body = threadBody;
    let req = parseThreadInput(body);
    // Palette: Enter on an empty body or an `@` query goes to the highlighted item.
    if (paletteQuery !== null && !body.startsWith("+")) {
      const sel = paletteItems[paletteSel];
      if (sel) req = { op: "go", text: sel.name };
    }
    if (!req) return;
    threadBusy = true;
    threadError = null;
    const r = await window.noteAgent.threadOp(req.op, req.text);
    threadBusy = false;
    if (r.error) {
      threadError = r.error;
      reportHeight();
      return;
    }
    if (r.state) threadsState = r.state;
    clearEditor();
    window.noteAgent.hide(); // the cue is left; back to work
  }

  function onEnter(): boolean {
    if (!threadMode) return false;
    void threadSubmit();
    return true;
  }
  function onArrow(delta: number): boolean {
    if (!threadMode || paletteQuery === null || !paletteItems.length) return false;
    paletteSel = (paletteSel + delta + paletteItems.length) % paletteItems.length;
    return true;
  }
  function enterThreadMode(): void {
    store.activeId = null;
    if (view) setDoc(view, "> ");
    threadError = null;
    focusEditor();
    reportHeight();
  }
  /** "18m" / "overdue" for a timed wait, from the spec's wake ISO. */
  const waitIn = (t: Thread): string => {
    if (!t.wait?.until) return "";
    const mins = Math.ceil((Date.parse(t.wait.until) - now) / 60_000);
    return mins <= 0
      ? "overdue"
      : mins < 60
        ? `${mins}m`
        : `${Math.floor(mins / 60)}h${mins % 60 ? `${mins % 60}m` : ""}`;
  };
  const statusDot = (t: Thread): string => (t.status === "waiting" ? "◔" : t.status === "parked" ? "○" : "●");
  const threadWhen = (t: Thread): string => {
    const [day, time] = t.lastAt.split(" ");
    return day === threadsState.day ? (time ?? "") : (day ?? "");
  };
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
  let proposals = $state<{ id: string; intent: string; source: string; status?: "pending" | "declined" }[]>([]);
  let slots = $state<{ id: string; intent: string; source: string; done?: "applied" | "declined" }[]>([]);

  const asSlot = (p: (typeof proposals)[number]) => ({
    id: p.id,
    intent: p.intent,
    source: p.source,
    ...(p.status === "declined" ? { done: "declined" as const } : {}),
  });
  function rebuildSlots() {
    slots = proposals.slice(0, 9).map(asSlot);
  }
  /** New proposals append to the end; existing slots never reorder or vanish mid-session.
   *  A slot the server now reports as declined (dismissed elsewhere) turns dismissed here. */
  function syncSlots() {
    const byId = new Map(proposals.map((p) => [p.id, p]));
    slots = slots.map((s) => (!s.done && byId.get(s.id)?.status === "declined" ? { ...s, done: "declined" } : s));
    const known = new Set(slots.map((s) => s.id));
    const add = proposals.filter((p) => !known.has(p.id));
    if (add.length && slots.length < 9) slots = [...slots, ...add.slice(0, 9 - slots.length).map(asSlot)];
  }

  function actOnSlot(n: number, decline: boolean) {
    const s = slots[n - 1];
    if (!s || s.done) return;
    if (decline) window.noteAgent.declineProposal(s.id);
    else window.noteAgent.approveProposal(s.id);
    slots = slots.map((x) => (x.id === s.id ? { ...x, done: decline ? "declined" : "applied" } : x));
    proposals = decline
      ? proposals.map((x) => (x.id === s.id ? { ...x, status: "declined" as const } : x))
      : proposals.filter((x) => x.id !== s.id); // server broadcast confirms
  }

  // Ambient settle indicator: hand-edited notes waiting for the quiet window, with
  // GitHub-style +/− line counts and a countdown. ⌘P processes them now.
  let settleFiles = $state<{ path: string; added: number; removed: number }[]>([]);
  let settleFireAt = $state<string | null>(null);
  let now = $state(Date.now());
  const settleAdded = $derived(settleFiles.reduce((n, f) => n + f.added, 0));
  const settleRemoved = $derived(settleFiles.reduce((n, f) => n + f.removed, 0));
  const settleIn = $derived.by(() => {
    if (!settleFireAt) return "";
    const mins = Math.ceil((Date.parse(settleFireAt) - now) / 60_000);
    return mins <= 0 ? "now" : `in ${mins}m`;
  });

  function onProposalKeys(e: KeyboardEvent) {
    if (!e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "p" && !e.shiftKey) {
      if (!settleFiles.length) return;
      e.preventDefault();
      e.stopPropagation();
      window.noteAgent.settleFlush();
      return;
    }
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

  function onChange() {
    if (!view) return;
    isEmpty = view.state.doc.length === 0;
    docText = view.state.doc.toString();
    reportHeight();
  }

  function clearEditor() {
    view?.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "" } });
    isEmpty = true;
    docText = "";
  }

  function submit(text: string) {
    if (text.startsWith(">")) {
      void threadSubmit(); // ⌘⏎ in thread mode behaves like Enter
      return;
    }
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
      onChange,
      onEnter,
      onArrow,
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
      if (m.type === "settle.state") {
        settleFiles = m.files;
        settleFireAt = m.fireAt;
      }
      if (m.type === "threads.state") threadsState = m.state;
    });
    window.noteAgent.onShowThreads(enterThreadMode);
    window.addEventListener("keydown", onProposalKeys, true);
    const tick = setInterval(() => (now = Date.now()), 15_000);
    onDestroyTick = () => clearInterval(tick);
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
    // Two-finger scroll moves the pill unless the content under the cursor can scroll.
    const uninstallScrollDrag = installScrollDrag();
    return () => {
      uninstallScrollDrag();
      onDestroyTick?.();
      view?.destroy();
    };
  });
  let onDestroyTick: (() => void) | null = null;

  // Grow/scroll as the active transcript or the offline queue changes.
  $effect(() => {
    track(
      active?.events.length,
      active?.status,
      visibleQueued.length,
      slots.length,
      slots.filter((s) => s.done).length,
      settleFiles.length,
      threadMode,
      paletteItems.length,
      threadError,
      threadsState.current,
    );
    reportHeight();
    scrollBottom();
  });

  const noteName = (p: string) => p.split("/").pop() ?? p;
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
<!-- Two-finger scroll (or a mouse drag) anywhere that isn't content moves the pill — see
     lib/scrollDrag.ts. `no-drag` marks the interactive regions that keep their own gestures.
     No -webkit-app-region: on macOS it swallows wheel events before the page sees them. -->
<div class="min-h-screen w-screen bg-black/45 font-sans">
  <div bind:this={shellEl} class="flex max-h-[520px] flex-col">
    {#if widgetApp}
      <div class="flex items-center gap-2 px-4 pt-2">
        <span class="text-[11px] text-neutral-500">{widgetApp}</span>
        <button
          onclick={() => {
            widgetApp = null;
            reportHeight();
          }}
          class="ml-auto rounded px-1.5 text-[13px] text-neutral-500 hover:text-neutral-200 no-drag"
          title="close">✕</button
        >
      </div>
      <WidgetHost app={widgetApp} />
    {/if}
    <!-- Kept mounted (display:contents) so the editor survives opening/closing a widget. -->
    <div style:display={widgetApp ? "none" : "contents"}>
      {#if active}
        <div bind:this={transcriptEl} class="min-h-0 flex-1 overflow-y-auto px-4 pb-2 pt-3 text-[13px] no-drag">
          <div class="mb-2 flex items-center gap-2 text-[11px] text-neutral-500">
            <span class="text-neutral-400">{noteName(active.notePath)}</span>
            <span>{active.status}</span>
            <span class="ml-auto tabular-nums text-neutral-600">{histPos} / {store.order.length}</span>
          </div>

          {#each active.events as e, i (i)}
            {#if e.kind === "user_message"}
              <div class="mb-1 mt-3 font-medium text-neutral-100">{e.text}</div>
            {:else if e.kind === "agent_message"}
              {#if cleanAgent(e.text ?? "")}
                <!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitized by DOMPurify in renderMarkdown ($lib/md) -->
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
                {#each parseDiff(e.text ?? "") as dl, j (j)}
                  <div class="whitespace-pre-wrap px-2 py-px text-[12px] leading-snug {diffClass(dl.type)}">
                    {dl.text}
                  </div>
                {/each}
              </div>
            {:else if e.kind === "notify"}
              <div class="my-1.5 rounded-lg border border-sky-400/30 bg-sky-400/10 p-3">
                <div class="text-[14px] text-neutral-100">{e.text}</div>
                {#if e.suggestions?.length}
                  <div class="mt-2 flex flex-wrap gap-2">
                    {#each e.suggestions as s, j (j)}
                      <button
                        onclick={() => window.noteAgent.followUp(active.id, s)}
                        class="rounded-full bg-white/10 px-2.5 py-1 text-[12px] text-neutral-200 hover:bg-white/20 no-drag"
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
                  onclick={() => window.noteAgent.confirmAction(active.id)}
                  class="rounded-md bg-emerald-500/90 px-2.5 py-1 text-[12px] font-medium text-white no-drag"
                >
                  {active.pendingAction.kind === "move_note"
                    ? "Move & open"
                    : active.pendingAction.kind === "create_spec"
                      ? "Create & schedule"
                      : "Create & open"}
                </button>
                <span class="flex items-center gap-1.5 text-[11px] text-neutral-500">
                  <Kbd label="⌘⏎" /> confirm <span class="ml-1">or type to adjust</span>
                </span>
              </div>
            </div>
          {/if}
        </div>
      {/if}

      <div class="flex items-start gap-3 px-4 py-2.5 {active ? 'border-t border-white/10' : ''}">
        <!-- The one dot that means something: connection status. Hover for detail. -->
        <div class="group relative mt-[7px] shrink-0 no-drag">
          <div class="h-2 w-2 rounded-full {connected ? 'bg-emerald-400/90' : 'bg-amber-400/80'}"></div>
          <div
            class="pointer-events-none absolute left-4 top-[-6px] z-50 hidden whitespace-nowrap rounded-[3px] border border-white/10 bg-neutral-900/95 px-2 py-1 text-[11px] text-neutral-300 group-hover:block"
          >
            {connected
              ? "connected to neutron"
              : `offline${queued.length ? ` — ${queued.length} queued, sends on reconnect` : " — captures will queue"}`}
          </div>
        </div>
        <div class="relative min-w-0 flex-1 no-drag">
          {#if isEmpty}
            <div
              class="pointer-events-none absolute left-[6px] top-0 z-0 flex select-none items-baseline gap-3 text-[15px] leading-[1.55] text-neutral-300"
            >
              <span>{active ? "Reply to continue…" : "Command…"}</span>
              {#if !active && currentThread}
                <!-- Ambient: the current thread and its resumption cue, in place of the hints. -->
                <span class="flex min-w-0 items-center gap-1.5 truncate text-[12px] text-neutral-500">
                  <span class={currentThread.status === "waiting" ? "text-amber-300/80" : "text-emerald-400/80"}
                    >{statusDot(currentThread)}</span
                  >
                  <span class="text-neutral-300">{currentThread.name}</span>
                  {#if currentThread.wait}<span
                      >· ~{currentThread.wait.what}{waitIn(currentThread) ? ` (${waitIn(currentThread)})` : ""}</span
                    >{/if}
                  {#if currentThread.cue}<span class="truncate">· {currentThread.cue}</span>{/if}
                  <span class="ml-1"><Kbd label=">" dim /></span>
                </span>
              {:else}
                <span class="flex items-center gap-1.5 text-[12px] text-neutral-500">
                  <Kbd label="⌘⏎" />
                  {active ? "reply" : "send"}
                  <span class="ml-1.5"><Kbd label="⌘↑" /></span> history
                  <span class="ml-1.5"><Kbd label="⇧⎋" /></span> close
                </span>
              {/if}
            </div>
          {/if}
          <div bind:this={editorEl} class="relative z-10"></div>
        </div>
      </div>

      {#if threadMode}
        <!-- Thread mode: the resume palette. Current thread's tail on top, then live threads. -->
        <div class="border-t border-white/10 px-4 py-2 no-drag text-[13px]">
          {#if threadError}
            <div class="mb-1 text-[12px] text-red-400">{threadError}</div>
          {/if}
          {#if paletteQuery === null}
            {#if currentThread}
              <div class="flex items-center gap-2 text-[12px] text-neutral-500">
                <span class="text-neutral-400">on</span>
                <span class="text-neutral-200">{currentThread.name}</span>
                {#if currentThread.cue}<span class="truncate">· {currentThread.cue}</span>{/if}
              </div>
            {:else}
              <div class="text-[12px] text-neutral-500">
                no current thread — <span class="text-neutral-300">+name</span> starts one
              </div>
            {/if}
          {:else}
            {#each paletteItems as t, i (t.slug + t.startedDay)}
              <div
                class="flex items-center gap-2 rounded px-1 py-0.5 {i === paletteSel
                  ? 'bg-white/10 text-neutral-100'
                  : 'text-neutral-400'}"
              >
                <span
                  class={t.status === "waiting"
                    ? "text-amber-300/80"
                    : t.status === "parked"
                      ? "text-neutral-600"
                      : "text-emerald-400/80"}>{statusDot(t)}</span
                >
                <span class="shrink-0 {t.name === threadsState.current ? 'font-medium' : ''}">{t.name}</span>
                {#if t.wait}<span class="shrink-0 text-[12px] text-neutral-500"
                    >~{t.wait.what}{waitIn(t) ? ` ${waitIn(t)}` : ""}</span
                  >{/if}
                {#if t.parent}<span class="shrink-0 text-[11px] text-neutral-600">↰ {t.parent}</span>{/if}
                <span class="min-w-0 flex-1 truncate text-[12px] text-neutral-500">{t.cue}</span>
                <span class="shrink-0 text-[11px] tabular-nums text-neutral-600">{threadWhen(t)}</span>
              </div>
            {/each}
            {#if paletteQuery && !paletteItems.length}
              <div class="text-[12px] text-neutral-500">
                {#if threadBody.startsWith("+")}⏎ starts <span class="text-neutral-300">{paletteQuery}</span>{:else}no
                  thread matches “{paletteQuery}”{/if}
              </div>
            {:else if !threadsState.threads.length}
              <div class="text-[12px] text-neutral-500">
                no threads yet — <span class="text-neutral-300">+name</span> starts one
              </div>
            {/if}
          {/if}
          <div class="mt-1.5 flex items-center gap-2 text-[11px] text-neutral-600">
            <span><Kbd label="~" dim /> wait</span>
            <span><Kbd label="+" dim /> new</span>
            <span><Kbd label="@" dim /> go</span>
            <span><Kbd label="x" dim /> done</span>
            <span><Kbd label="z" dim /> park</span>
            <span class="ml-auto"><Kbd label="⏎" dim /> {threadBusy ? "…" : "send"}</span>
          </div>
        </div>
      {/if}

      {#if slots.length}
        <div class="border-t border-white/10 px-4 py-2 no-drag">
          <div class="mb-1 flex items-center gap-1.5 text-[11px] text-neutral-500">
            proposed
            <span class="ml-2"><Kbd label="⌘n" dim /></span> add
            <span class="ml-1.5"><Kbd label="⌘⇧n" dim /></span> skip
          </div>
          {#each slots as s, i (s.id)}
            <div class="flex items-center gap-2 py-0.5 text-[13px] {s.done ? 'text-neutral-600' : 'text-neutral-300'}">
              <span class="w-9 shrink-0 tabular-nums {s.done === 'applied' ? 'text-emerald-400/90' : ''}">
                {#if s.done === "applied"}✓{:else if s.done === "declined"}–{:else}<Kbd label={`⌘${i + 1}`} />{/if}
              </span>
              <span class="min-w-0 flex-1 truncate">{s.intent}</span>
              <span class="shrink-0 text-[11px] text-neutral-700">{s.source}</span>
            </div>
          {/each}
        </div>
      {/if}

      {#if visibleQueued.length}
        <div class="border-t border-white/10 px-4 py-2 no-drag">
          <div class="mb-1 text-[11px] text-amber-400/80">
            {connected ? "unconfirmed" : "offline"} — {visibleQueued.length} queued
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

    {#if settleFiles.length}
      <!-- Ambient: hand edits waiting for the settle window. Not a section — one quiet line. -->
      <div class="flex items-center gap-1.5 px-4 pb-1 pt-1.5 text-[11px] text-neutral-500 no-drag">
        <span>{settleFiles.length} {settleFiles.length === 1 ? "note" : "notes"} edited</span>
        {#if settleAdded}<span class="text-emerald-400/80">+{settleAdded}</span>{/if}
        {#if settleRemoved}<span class="text-red-400/80">−{settleRemoved}</span>{/if}
        <span class="ml-1">processing {settleIn}</span>
        <span class="ml-2"><Kbd label="⌘P" dim /></span> now
      </div>
    {/if}
  </div>
</div>
