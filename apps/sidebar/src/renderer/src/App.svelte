<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import type { EditorView } from "@codemirror/view";
  import { store } from "$lib/store.svelte";
  import * as act from "$lib/actions";
  import * as history from "$lib/history";
  import { createEditor, enterInsert, exitInsert, setDoc, type VimMode } from "$lib/editor";
  import { KeySeq, keyToken, type Bindings } from "$lib/keys";
  import { renderMarkdown } from "$lib/md";
  import { ago, clock, dayKey, dayLabel, duration } from "$lib/time";
  import { bodyOf, isThread, stanceIn, titleOf, withTitle, type Draft, type Entry, type Id, type Stance, type Visit } from "$shared/model";
  import { Badge } from "$lib/components/ui/badge";
  import { fuzzyScore } from "$shared/fuzzy";
  import { STANCE_TONE } from "$lib/stance";
  import EntryView from "$lib/Entry.svelte";
  import Editor from "$lib/Editor.svelte";
  import Switcher from "$lib/Switcher.svelte";
  import Help from "$lib/Help.svelte";
  import Keys from "$lib/Keys.svelte";
  import Rich from "$lib/Rich.svelte";
  import ArrowRight from "@lucide/svelte/icons/arrow-right";
  import Gauge from "@lucide/svelte/icons/gauge";
  import Plus from "@lucide/svelte/icons/plus";
  import X from "@lucide/svelte/icons/x";
  import Timer from "@lucide/svelte/icons/timer";
  import TimerOff from "@lucide/svelte/icons/timer-off";
  import Cloud from "@lucide/svelte/icons/cloud";
  import CloudOff from "@lucide/svelte/icons/cloud-off";
  import CloudUpload from "@lucide/svelte/icons/cloud-upload";
  import type { CyclePhase, SidebarStatus, SummonTarget } from "../../preload/index";

  type Overlay =
    | { kind: "switcher"; purpose: "go" | "dest" | "file" | "move" | "child" | "in" | "up"; entry?: Id; from?: Id; back: "root" | "composer" }
    | { kind: "cycle"; index: number }
    | { kind: "help" }
    | { kind: "command" };

  // ---- model views ----------------------------------------------------------------------
  // What you're looking at vs. the thread you're in. With focus tracking on (the default) they're
  // the same: going somewhere records a focus. With it off, going somewhere only changes the view,
  // and t records a focus by hand. Writing (entry box, s) goes into what you're looking at.
  // Tracking itself is a fact in the log, so it's the same on every device.
  const tracking = $derived.by(() => {
    void store.rev;
    return store.model.tracking;
  });
  let viewId = $state<Id | null>(null);
  /** The thread you're in (recorded). */
  const focused = $derived.by(() => {
    void store.rev;
    return store.model.current;
  });
  /** The thread you're looking at. */
  const current = $derived.by(() => {
    void store.rev;
    const e = viewId ? store.model.get(viewId) : undefined;
    return e && !e.deleted ? e : undefined;
  });
  // Tracking on: the view follows the recorded focus (including focus changes from elsewhere,
  // like ⌥Tab or the away rule).
  $effect(() => {
    const f = focused?.id ?? null;
    const on = tracking;
    untrack(() => {
      if (on) viewId = f;
    });
  });
  /** Not in a thread: the view is the top of the tree (top-level threads + loose entries). */
  const atRoot = $derived(!current);
  const UNFILED = "__unfiled__";
  const unfiledCount = $derived.by(() => {
    void store.rev;
    return store.model.unfiled().length;
  });
  /** The zoomed-out view is organized by attention, not structure: every unfinished thread,
   *  most recently in first, wherever else it's associated. */
  const topThreads = $derived.by(() => {
    void store.rev;
    return store.model.threads().filter((t) => t.state !== "resolved");
  });
  const rootCount = $derived.by(() => {
    return topThreads.length;
  });
  const stack = $derived.by(() => {
    void store.rev;
    return store.model.stack();
  });
  const threads = $derived.by(() => {
    void store.rev;
    const all = store.model.threads();
    return [...all.filter((t) => t.state !== "resolved"), ...all.filter((t) => t.state === "resolved")];
  });
  /** Where f / m can put the selected entry: any thread it isn't already in (and not itself). */
  const fileItems = $derived.by(() => {
    void store.rev;
    const o = overlay;
    const e = o?.kind === "switcher" && o.entry ? store.model.get(o.entry) : undefined;
    return e ? threads.filter((t) => t.id !== e.id && !e.filings.has(t.id)) : threads;
  });
  const body = $derived.by(() => {
    void store.rev;
    return bodyOf(current);
  });
  // Plain view values: model entries are mutated in place, so anything shown from them is
  // re-derived per store revision (a same-reference $derived would never re-render).
  const head = $derived.by(() => {
    void store.rev;
    return current
      ? { id: current.id, title: titleOf(current), state: current.state, outcome: current.outcome, text: current.text }
      : null;
  });
  /** Threads the current one sits inside (`-` goes up to the first; at the top, to the root). */
  const parents = $derived.by(() => {
    void store.rev;
    if (!current) return [];
    return [...current.filings.keys()].map((id) => ({ id, title: titleOf(store.model.get(id)) }));
  });
  const behind = $derived.by(() => {
    void store.rev;
    return stack
      .filter((t) => t.id !== current?.id)
      .slice(0, 4)
      .map((t) => ({ id: t.id, title: titleOf(t) }));
  });

  // ---- the log as an outline ---------------------------------------------------------------
  // Rows are the view's entries, with any opened folds' contents inlined beneath them. A row's
  // key is its path of ids, so the same thread can be open in two places independently.
  type Row = { key: string; entry: Entry; depth: number; context: Id | null; thread: boolean; expanded: boolean };
  let expanded = $state<string[]>([]);
  const rows = $derived.by((): Row[] => {
    void store.rev;
    const open = new Set(expanded);
    const out: Row[] = [];
    const add = (entries: Entry[], depth: number, context: Id | null, path: string) => {
      for (const e of entries) {
        const thread = isThread(e);
        const key = `${path}/${e.id}`;
        // Containment can loop; never open a thread inside itself.
        const isOpen = thread && open.has(key) && !path.split("/").includes(e.id);
        out.push({ key, entry: e, depth, context, thread, expanded: thread ? isOpen : open.has(key) });
        if (isOpen) add(store.model.members(e.id), depth + 1, e.id, key);
      }
    };
    if (current) add(store.model.members(current.id), 0, current.id, current.id);
    else add([...topThreads, ...store.model.unfiled()], 0, null, "");
    return out;
  });
  const topCount = $derived(rows.filter((r) => r.depth === 0).length);

  // Time spent in the thread shows in its log, placed among the entries by when it started, so
  // focus isn't state you can't see. These marks aren't rows: j/k pass over them.
  type Mark = { key: string; span: Visit; day?: string };
  const layout = $derived.by(() => {
    void store.rev;
    const before = new Map<number, Mark[]>();
    const after: Mark[] = [];
    const rowDay = new Set<number>();
    if (!current) return { before, after, rowDay };
    const spans = store.model.spansIn(current.id);
    let k = 0;
    let lastDay = "";
    const take = (until: string | null, into: Mark[]) => {
      while (k < spans.length && (until === null || spans[k]!.start <= until)) {
        const s = spans[k++]!;
        const d = dayKey(s.start);
        into.push({ key: `focus:${s.start}`, span: s, day: d !== lastDay ? s.start : undefined });
        lastDay = d;
      }
    };
    rows.forEach((r, i) => {
      if (r.depth > 0) return;
      const marks: Mark[] = [];
      take(r.entry.createdAt, marks);
      if (marks.length) before.set(i, marks);
      const d = dayKey(r.entry.createdAt);
      if (d !== lastDay) rowDay.add(i);
      lastDay = d;
    });
    take(null, after);
    return { before, after, rowDay };
  });
  /** For _ (up): the threads this one is in, most recently visited first. */
  const upItems = $derived.by(() => {
    void store.rev;
    if (!current) return [];
    return threads.filter((t) => current.filings.has(t.id));
  });
  /** For F: the threads this one is already in (picking removes), then everything else. */
  const inItems = $derived.by(() => {
    void store.rev;
    if (!current) return [];
    const isIn = (t: Entry) => current.filings.has(t.id);
    return [...threads.filter(isIn), ...threads.filter((t) => t.id !== current.id && !isIn(t))];
  });

  // ---- UI state --------------------------------------------------------------------------
  let overlay = $state<Overlay | null>(null);
  let selectedKey = $state<string | null>(null);
  type Editing =
    | { kind: "entry"; key: string; id: Id; insert: "start" | "end" | false; cursor?: "start" | "end" }
    | { kind: "body"; id: Id };
  let editing = $state<Editing | null>(null);
  let composerFocused = $state(false);
  let vimMode = $state<VimMode>("normal");
  let extraDests = $state<Id[]>([]);
  let stance = $state<Stance | null>(null);
  let quick = $state(false);
  let windowFocused = $state(document.hasFocus());
  let message = $state<{ text: string; tone: "info" | "warn" } | null>(null);
  let status = $state<SidebarStatus | null>(null);
  let pending = $state("");
  let commandText = $state("");
  let now = $state(Date.now());

  let rootEl: HTMLDivElement;
  let logEl: HTMLElement;
  let composerEl: HTMLDivElement;
  let commandEl = $state<HTMLInputElement>();
  let composer: EditorView | undefined;
  let editorRef = $state<{ focus: () => void; commit: () => void }>();

  const dests = $derived(current ? [current.id, ...extraDests.filter((d) => d !== current.id)] : extraDests);
  /** Where an entry goes: exactly the threads you chose. A filing is a claim you make; nothing
   *  is added or dropped for you. */
  const effectiveDests = $derived(dests);
  const destChips = $derived.by(() => {
    void store.rev;
    return effectiveDests.map((id) => ({ id, title: titleOf(store.model.get(id)) }));
  });
  // ---- # in the entry box: pick threads to file into, inline -------------------------------
  // "#" (not "# ", a heading) opens a picker on the text after it. Picking adds the thread as a
  // destination and removes the "#query" text; picking one already added removes it.
  type Mention = { from: number; to: number; query: string };
  type MentionItem =
    | { kind: "thread"; entry: Entry; added: boolean }
    | { kind: "create"; name: string }
    | { kind: "stance"; value: Stance; current: boolean };
  let mention = $state<Mention | null>(null);
  let mentionSel = $state(0);
  let mentionDismissed = -1; // Esc closes the picker for that "#" until the text changes

  function watchMention(view: EditorView): void {
    const { head } = view.state.selection.main;
    const line = view.state.doc.lineAt(head);
    const before = line.text.slice(0, head - line.from);
    const m = /(^|\s)#([^\s#]*)$/.exec(before);
    if (!m || !view.hasFocus) {
      mention = null;
      if (!m) mentionDismissed = -1; // that "#" is gone (or you've moved off it): forget the Esc
      return;
    }
    const from = head - m[2]!.length - 1;
    if (from === mentionDismissed) return;
    mentionDismissed = -1;
    if (mention?.from !== from) mentionSel = 0;
    mention = { from, to: head, query: m[2]! };
  }

  const mentionItems = $derived.by((): MentionItem[] => {
    void store.rev;
    if (!mention) return [];
    // Never offer the thread you're in, or anything that already contains a destination.
    const pool = threads.filter((t) => t.id !== current?.id && t.state !== "resolved");
    const q = mention.query.trim();
    const ranked = q
      ? pool
          .map((t) => ({ t, s: fuzzyScore(q, titleOf(t)) }))
          .filter((x) => x.s > 0)
          .sort((a, b) => b.s - a.s)
          .map((x) => x.t)
      : [
          // Threads you've already added come first, newest first, so "# ↵" takes the last one back.
          ...[...extraDests].reverse().map((id) => pool.find((t) => t.id === id)).filter((t): t is Entry => !!t),
          ...pool.filter((t) => !extraDests.includes(t.id)), // then recent threads, then by activity
        ];
    const out: MentionItem[] = ranked.slice(0, 6).map((entry) => ({ kind: "thread", entry, added: extraDests.includes(entry.id) }));
    // "#3": stance for this entry, offered first.
    if (/^[1-5]$/.test(q)) out.unshift({ kind: "stance", value: Number(q) as Stance, current: stance === Number(q) });
    const isStance = /^[1-5]$/.test(q);
    if (q && !isStance && !threads.some((t) => titleOf(t).toLowerCase() === q.toLowerCase()))
      out.push({ kind: "create", name: q });
    return out;
  });

  async function acceptMention(item: MentionItem | undefined): Promise<void> {
    const m = mention;
    if (!m || !item || !composer) return;
    composer.dispatch({ changes: { from: m.from, to: m.to, insert: "" } });
    mention = null;
    if (item.kind === "stance") {
      stance = item.current ? null : item.value;
    } else if (item.kind === "create") {
      const id = await act.createThread(item.name);
      extraDests = [...extraDests, id];
    } else {
      const id = item.entry.id;
      extraDests = extraDests.includes(id) ? extraDests.filter((d) => d !== id) : [...extraDests, id];
    }
  }

  function removeDest(id: Id): void {
    extraDests = extraDests.filter((d) => d !== id);
  }

  const selIndex = $derived.by(() => {
    if (!rows.length) return -1;
    const i = selectedKey ? rows.findIndex((r) => r.key === selectedKey) : -1;
    return i >= 0 ? i : rows.length - 1;
  });
  const selRow = $derived(selIndex >= 0 ? rows[selIndex] : undefined);
  const selected = $derived(selRow?.entry);

  // Follow the tail: switching threads selects the newest row, and a new entry arriving while
  // the newest was selected moves the selection along.
  let lastView: string | undefined;
  let prevLast: string | null = null;
  $effect(() => {
    const view = current?.id ?? "";
    const last = rows.at(-1)?.key ?? null;
    untrack(() => {
      if (view !== lastView) {
        lastView = view;
        selectedKey = last;
        extraDests = [];
        editing = null;
      } else if (selectedKey === null || selectedKey === prevLast) {
        selectedKey = last;
      }
      prevLast = last;
    });
  });

  $effect(() => {
    const i = selIndex;
    const key = selRow?.key;
    void rows.length;
    void editing;
    void tick().then(() => {
      if (i === rows.length - 1) logEl?.scrollTo({ top: logEl.scrollHeight });
      else logEl?.querySelector(`[data-row="${CSS.escape(key ?? "")}"]`)?.scrollIntoView({ block: "nearest" });
    });
  });

  /** A day heading before row i: top-level entries only, when the day changes. At the root,
   *  thread rows (ordered by activity) get none; loose entries after them start a new run. */
  /** At the root: the first thread row, and the first loose entry, start their sections. */
  function sectionStart(i: number): boolean {
    const r = rows[i];
    if (!r) return false;
    for (let j = i - 1; j >= 0; j--) if (rows[j]!.depth === 0) return rows[j]!.thread !== r.thread;
    return true;
  }

  function dayBreak(i: number): boolean {
    const r = rows[i];
    if (!r || r.depth > 0 || (!current && r.thread)) return false;
    if (current) return layout.rowDay.has(i);
    for (let j = i - 1; j >= 0; j--) {
      const p = rows[j]!;
      if (p.depth > 0) continue;
      if (!current && p.thread) return true;
      return dayKey(p.entry.createdAt) !== dayKey(r.entry.createdAt);
    }
    return true;
  }

  // ---- helpers ---------------------------------------------------------------------------
  let flashTimer: ReturnType<typeof setTimeout> | undefined;
  function flash(text: string, tone: "info" | "warn" = "info"): void {
    message = { text, tone };
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => (message = null), 2600);
  }

  function focusRoot(): void {
    rootEl?.focus();
  }

  /** From the entry box to the outline: land on the newest row, which then follows the tail. */
  function toOutline(): void {
    selectedKey = rows.at(-1)?.key ?? null;
    focusRoot();
  }

  function focusComposer(): void {
    if (!composer) return;
    overlay = null;
    composer.focus();
    enterInsert(composer);
  }

  function move(delta: number): void {
    if (!rows.length) return;
    const i = Math.max(0, Math.min(rows.length - 1, selIndex + delta));
    selectedKey = rows[i]!.key;
  }

  function moveTo(i: number): void {
    if (rows.length) selectedKey = rows[Math.max(0, Math.min(rows.length - 1, i))]!.key;
  }

  function selectEntry(id: Id): void {
    const r = rows.find((x) => x.entry.id === id && x.depth === 0) ?? rows.find((x) => x.entry.id === id);
    if (r) selectedKey = r.key;
  }

  const halfPage = () => Math.max(1, Math.floor((logEl?.clientHeight ?? 400) / 2 / 44));

  // ---- folds -----------------------------------------------------------------------------
  function setOpen(key: string, open: boolean): void {
    expanded = open
      ? [...new Set([...expanded, key])]
      : expanded.filter((k) => k !== key && !k.startsWith(`${key}/`));
  }

  /** l: open the selected thread's fold; if it's already open, step into it. */
  function openFold(): void {
    const r = selRow;
    if (!r) return;
    if (!r.thread) {
      if (!r.expanded) setOpen(r.key, true); // a long entry, in full
      return;
    }
    if (!r.expanded) setOpen(r.key, true);
    else if (rows[selIndex + 1]?.depth === r.depth + 1) move(1);
    else flash("Empty thread, [[↵]] to go in and write there");
  }

  /** An open fold with nothing in it (rows only exist for entries, so say so explicitly). */
  function openAndEmpty(i: number): boolean {
    const r = rows[i];
    return !!r?.thread && r.expanded && rows[i + 1]?.depth !== r.depth + 1;
  }

  /** h: fold an open thread; otherwise go to the thread this row sits under. */
  function closeFold(): void {
    const r = selRow;
    if (!r) return;
    if (r.expanded) setOpen(r.key, false);
    else if (r.depth > 0) selectedKey = r.key.slice(0, r.key.lastIndexOf("/"));
  }

  function toggleFold(): void {
    const r = selRow;
    if (r) setOpen(r.key, !r.expanded);
  }

  /** zR opens every visible fold (repeat to go deeper); zM closes them all. */
  function openAllVisible(): void {
    expanded = [...new Set([...expanded, ...rows.filter((r) => r.thread).map((r) => r.key)])];
  }
  function closeAll(): void {
    const prefix = current?.id ?? "";
    expanded = expanded.filter((k) => !k.startsWith(`${prefix}/`));
  }

  // ---- navigation between threads --------------------------------------------------------
  // Where you've been this session, like a browser's back list (null = All threads). Every
  // navigation records where it came from; going back doesn't.
  let visited: (Id | null)[] = [];

  /** Go somewhere (null = All threads). Tracking on: that's a recorded focus or unfocus.
   *  Off: only the view changes. */
  async function goTo(id: Id | null): Promise<void> {
    if (!tracking) {
      viewId = id;
      return;
    }
    if (id) await act.focusThread(id);
    else if (focused) await act.leaveThread(focused.id);
    else viewId = null;
  }

  function switchTo(id: Id): void {
    if (id === UNFILED) return void leave();
    if (id === current?.id) return;
    visited.push(current?.id ?? null);
    void goTo(id);
  }

  /** A thread made from the finder or the command line: go to it, by the same rules. */
  async function createAndGo(make: (focus: boolean) => Promise<Id>): Promise<void> {
    visited.push(current?.id ?? null);
    const id = await make(tracking);
    if (!tracking) viewId = id;
  }

  /** q: to All threads (with tracking on, that also means you're in no thread). */
  async function leave(): Promise<void> {
    if (!current) return flash("Already at All threads");
    const t = titleOf(current);
    visited.push(current.id);
    await goTo(null);
    flash(tracking ? `Left ${t}, [[-]] to go back` : "All threads, [[-]] to go back");
  }

  /** t: record that you're in what you're looking at (at All threads: in no thread). */
  async function recordFocus(): Promise<void> {
    if (current) {
      if (focused?.id !== current.id) await act.focusThread(current.id);
      flash(`In ${titleOf(current)}`);
    } else {
      if (focused) await act.leaveThread(focused.id);
      flash("In no thread");
    }
  }

  /** H: put the sidebar away entirely (other windows get their space back). ⌥Space or ⌥⇧P
   *  bring it back. */
  async function hideSidebar(): Promise<void> {
    status = await window.sidebar.setLayout({ hidden: true });
  }

  /** T: focus tracking on/off, on every device. Turning it on records where you are now. */
  async function toggleTracking(): Promise<void> {
    const on = !tracking;
    if (on) await recordFocus();
    await act.setTracking(on);
    flash(on ? "Focus tracking on" : "Focus tracking off: looking around isn't recorded, [[t]] records by hand");
  }

  /** -: back to where you were before (repeat to keep going back). With nothing left: All threads. */
  async function back(): Promise<void> {
    let prev: Id | null | undefined;
    // Skip spots that no longer make sense (deleted threads, or where you already are).
    do prev = visited.pop();
    while (prev !== undefined && prev !== null && (prev === current?.id || !store.model.get(prev) || store.model.get(prev)!.deleted));
    if (prev === undefined || prev === null) {
      if (current) await goTo(null);
      else if (prev === undefined) flash("Nothing to go back to");
      return;
    }
    await goTo(prev);
  }

  /** _: up to a thread this one is in. One: go there. Several: pick. None: All threads. */
  function goUp(): void {
    if (!current) return flash("Already at All threads");
    const ups = parents.filter((p) => !store.model.get(p.id)?.deleted);
    if (ups.length === 0) return void leave();
    if (ups.length === 1) return switchTo(ups[0]!.id);
    overlay = { kind: "switcher", purpose: "up", back: "root" };
  }

  /** F: put the thread you're in into another thread (or take it out of one). */
  function openIn(): void {
    if (!current) return flash("Open a thread first", "warn");
    overlay = { kind: "switcher", purpose: "in", back: "root" };
  }

  function alternate(): void {
    const prev = stack.find((t) => t.id !== current?.id);
    if (prev) switchTo(prev.id);
    else flash("No previous thread");
  }

  function openSwitcher(purpose: "go" | "dest" | "file" | "move" | "child" | "in" | "up", entry?: Id, from?: Id): void {
    if (purpose === "child" && !current) return flash("Open a thread first", "warn");
    overlay = { kind: "switcher", purpose, entry, from, back: purpose === "dest" ? "composer" : "root" };
  }

  /** m: move the selected entry out of the thread it's shown under and into another. An entry in
   *  no thread has nothing to move out of, so there it's the same as f. */
  function moveSelected(): void {
    const r = selRow;
    if (!r) return;
    if (r.context) openSwitcher("move", r.entry.id, r.context);
    else openSwitcher("file", r.entry.id);
  }

  async function moveEntryTo(entry: Id, from: Id, to: Id): Promise<void> {
    const e = store.model.get(entry);
    if (!e) return;
    if (selRow?.entry.id === entry) {
      const next = rows[selIndex + 1] ?? rows[selIndex - 1];
      selectedKey = next?.key ?? null;
    }
    await act.moveEntry(entry, from, to, stanceIn(e, from) ?? null);
    flash(`Moved to ${titleOf(store.model.get(to))}, u to undo`);
  }

  function closeOverlay(): void {
    const back = overlay?.kind === "switcher" ? overlay.back : "root";
    overlay = null;
    void tick().then(() => (back === "composer" ? focusComposer() : focusRoot()));
  }

  // ---- editing in place ------------------------------------------------------------------
  /** i / a: edit the selected row where it is (a thread row edits that thread's title and notes).
   *  With nothing to edit, write a new entry instead. */
  function editRow(insert: "start" | "end" | false, cursor?: "start" | "end"): void {
    const r = selRow;
    if (!r) return focusComposer();
    editing = { kind: "entry", key: r.key, id: r.entry.id, insert, cursor };
  }

  /** ↵: into a thread row; on an entry, append to it. */
  function enterSelected(): void {
    if (selRow?.thread) switchTo(selRow.entry.id);
    else editRow("end");
  }

  function editBody(): void {
    if (current) editing = { kind: "body", id: current.id };
  }

  async function saveEdit(text: string): Promise<void> {
    const target = editing && store.model.get(editing.id);
    editing = null;
    focusRoot();
    if (target && text !== target.text) await act.editText(target.id, text);
  }

  function cancelEdit(): void {
    editing = null;
    focusRoot();
  }

  /** j/k past an entry's edge while editing: carry on editing the neighbor (in normal mode). */
  function handoff(dir: 1 | -1): void {
    const next = rows[selIndex + dir];
    if (!next) return;
    selectedKey = next.key;
    if (!next.thread)
      editing = { kind: "entry", key: next.key, id: next.entry.id, insert: false, cursor: dir > 0 ? "start" : "end" };
  }

  async function capture(): Promise<void> {
    const res = await window.sidebar.capture({ thread: current?.id, caption: true });
    if (res.cancelled) flash("Capture cancelled");
    else if (res.entry) recordCapture(res.entry);
  }

  async function submitComposer(): Promise<void> {
    if (!composer) return;
    const text = composer.state.doc.toString().trim();
    const wasQuick = quick;
    quick = false;
    if (text) {
      const to = effectiveDests;
      await act.addEntry(text, to, stance);
      setDoc(composer, "");
      stance = null;
      extraDests = [];
      flash(to.length ? `Added to ${titleOf(store.model.get(to[0]))}${to.length > 1 ? ` +${to.length - 1}` : ""}` : "Added (unfiled)");
    }
    if (wasQuick) window.sidebar.yieldFocus();
  }



  async function unfileSelected(): Promise<void> {
    const r = selRow;
    if (!r?.context) return flash("Not in a thread", "warn");
    const next = rows[selIndex + 1] ?? rows[selIndex - 1];
    selectedKey = next?.key ?? null;
    await act.unfile(r.entry.id, r.context);
    flash(`Removed from ${titleOf(store.model.get(r.context))}, u to undo`);
  }

  /** D: delete the selected entry, or the selected thread (anything filed only there moves to
   *  the top level). u brings it back. */
  async function deleteSelected(): Promise<void> {
    const r = selRow;
    if (!r) return;
    const what = r.thread ? `thread “${titleOf(r.entry)}”` : "entry";
    const next = rows[selIndex + 1] ?? rows[selIndex - 1];
    selectedKey = next?.key ?? null;
    await act.deleteEntry(r.entry.id, `delete ${what}`);
    flash(`Deleted ${what}, u to undo`);
  }

  /** u / ⌃r: the outline's own undo history (inside an editor, u is the editor's text undo). */
  async function undoRedo(dir: "undo" | "redo"): Promise<void> {
    const res = await (dir === "undo" ? history.undo() : history.redo());
    if (!res) return flash(dir === "undo" ? "Nothing to undo" : "Nothing to redo");
    if ("blocked" in res) return flash(`Can't ${dir} “${res.blocked}”`, "warn");
    flash(`${dir === "undo" ? "Undid" : "Redid"} ${res.label}`);
  }

  /** A capture appended by the main process: remember it so u can take it back. */
  function recordCapture(entry: Id): void {
    const e = store.model.get(entry);
    if (!e) return;
    const applied: Draft[] = [
      { type: "create", data: { entry, text: e.text, attachments: e.attachments } },
      ...[...e.filings.keys()].map((thread): Draft => ({ type: "file", data: { entry, thread } })),
    ];
    history.record("capture", applied, [{ type: "delete", data: { entry } }]);
  }

  function setSelectedStance(n: Stance | null): void {
    const r = selRow;
    if (!r?.context || r.thread) return;
    void act.restance(r.entry.id, r.context, n);
    flash(n ? `Stance ${n}` : "Stance cleared");
  }

  function yank(): void {
    if (!selected) return;
    window.sidebar.copy(selected.text);
    flash("Copied");
  }

  function openAsset(): void {
    const a = selected?.attachments[0];
    if (a) window.sidebar.openAsset(`${a.sha}.${a.ext}`);
  }

  /** Esc in normal mode only closes things; ⇧Esc (handled in main) leaves the app. */
  function escape(): void {
    if (overlay) return closeOverlay();
    flash("[[⇧Esc]] to go back to your app");
  }

  // ---- switcher outcomes -----------------------------------------------------------------
  async function chooseThread(id: Id): Promise<void> {
    const o = overlay;
    if (o?.kind !== "switcher") return;
    if (o.purpose === "go" || o.purpose === "up") switchTo(id);
    else if (o.purpose === "in" && current) {
      const t = titleOf(store.model.get(id));
      if (current.filings.has(id)) {
        await act.unfile(current.id, id);
        flash(`No longer in ${t}`);
      } else {
        await act.fileInto(current.id, id);
        flash(`Now in ${t}`);
      }
    } else if (o.purpose === "child" && current) {
      if (id !== current.id) {
        await act.fileInto(id, current.id);
        switchTo(id);
      }
    } else if (o.purpose === "dest") {
      if (!extraDests.includes(id) && id !== current?.id) extraDests = [...extraDests, id];
    } else if (o.purpose === "move" && o.entry && o.from) {
      await moveEntryTo(o.entry, o.from, id);
    } else if (o.purpose === "file" && o.entry) {
      await act.fileInto(o.entry, id);
      flash(`Also in ${titleOf(store.model.get(id))}`);
    }
    closeOverlay();
  }

  async function createFromSwitcher(name: string): Promise<void> {
    const o = overlay;
    if (o?.kind !== "switcher") return;
    if (o.purpose === "go") {
      await createAndGo((focus) => act.newThread(name, focus));
    } else if (o.purpose === "child" && current) {
      const parent = current.id;
      await createAndGo((focus) => act.newChild(name, parent, focus));
    } else if (o.purpose === "in" && current) {
      const id = await act.createThread(name);
      await act.fileInto(current.id, id);
    } else if (o.purpose === "move" && o.entry && o.from) {
      const id = await act.createThread(name);
      await moveEntryTo(o.entry, o.from, id);
      return closeOverlay();
    } else {
      const id = await act.createThread(name);
      if (o.purpose === "dest") extraDests = [...extraDests, id];
      else if (o.entry) await act.fileInto(o.entry, id);
    }
    flash(`Created “${name}”`);
    closeOverlay();
  }

  // ---- command line ----------------------------------------------------------------------
  function openCommand(): void {
    commandText = "";
    overlay = { kind: "command" };
    void tick().then(() => commandEl?.focus());
  }

  async function runCommand(line: string): Promise<void> {
    const [cmd = "", ...rest] = line.trim().replace(/^:/, "").split(/\s+/);
    const arg = rest.join(" ").trim();
    const need = () => (current ? true : (flash("No current thread", "warn"), false));
    switch (cmd) {
      case "":
        return;
      case "e":
      case "edit":
      case "t":
      case "thread": {
        if (!arg) return flash(`usage: :${cmd} <thread>`, "warn");
        const hit = threads.find((t) => titleOf(t).toLowerCase() === arg.toLowerCase());
        if (hit) switchTo(hit.id);
        else await createAndGo((focus) => act.newThread(arg, focus));
        return;
      }
      case "sub":
      case "child":
        if (!arg) return flash(`usage: :${cmd} <thread>`, "warn");
        if (!current) return flash("Open a thread first", "warn");
        {
          const parent = current.id;
          await createAndGo((focus) => act.newChild(arg, parent, focus));
        }
        return;
      case "leave":
      case "close":
        return leave();
      case "in": {
        if (!current) return flash("Open a thread first", "warn");
        if (!arg) return openIn();
        const hit = threads.find((t) => titleOf(t).toLowerCase() === arg.toLowerCase());
        if (!hit) return flash(`No thread “${arg}”`, "warn");
        if (current.filings.has(hit.id)) await act.unfile(current.id, hit.id), flash(`No longer in ${titleOf(hit)}`);
        else await act.fileInto(current.id, hit.id), flash(`Now in ${titleOf(hit)}`);
        return;
      }
      case "delete": {
        if (!need()) return;
        const t = titleOf(current);
        await act.deleteEntry(current!.id, `delete thread “${t}”`);
        return flash(`Deleted thread “${t}”, u to undo`);
      }
      case "top":
      case "root":
      case "unfiled":
        return leave();
      case "new":
        if (!arg) return flash("usage: :new <thread>", "warn");
        await createAndGo((focus) => act.newThread(arg, focus));
        return;
      case "rename":
        if (!need() || !arg) return;
        await act.editText(current!.id, withTitle(current!, arg));
        return;
      case "open":
        if (need()) await act.openPursuit(current!.id), flash("Opened as a pursuit");
        return;
      case "done":
        if (need()) await act.resolve(current!.id, "done"), flash("Done");
        return;
      case "letgo":
      case "drop":
        if (need()) await act.resolve(current!.id, "let_go"), flash("Let go");
        return;
      case "hide":
        return hideSidebar();
      case "pin":
      case "unpin":
        status = await window.sidebar.setLayout({ pinned: cmd === "pin" });
        return;
      case "side":
        if (arg !== "left" && arg !== "right") return flash("usage: :side left|right", "warn");
        status = await window.sidebar.setLayout({ side: arg });
        return;
      case "width": {
        const w = Number(arg);
        if (!Number.isFinite(w) || w < 240) return flash("usage: :width <px ≥ 240>", "warn");
        status = await window.sidebar.setLayout({ width: w });
        return;
      }
      case "capture":
        return capture();
      case "help":
      case "h":
        overlay = { kind: "help" };
        return;
      case "q":
      case "quit":
        return window.sidebar.yieldFocus();
      case "wm": {
        const d = (await window.sidebar.debug()) as { status?: Record<string, unknown> };
        console.log("[wm]", d);
        return flash(`wm ${JSON.stringify(d.status ?? {})}`);
      }
      default:
        flash(`Not a command: ${cmd}`, "warn");
    }
  }

  function onCommandKey(e: KeyboardEvent): void {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      const line = commandText;
      overlay = null;
      focusRoot();
      void runCommand(line);
    } else if (e.key === "Escape" || (e.key === "Backspace" && commandText === "")) {
      e.preventDefault();
      closeOverlay();
    }
  }

  // ---- normal-mode keys ------------------------------------------------------------------
  const stanceKeys = Object.fromEntries(
    [1, 2, 3, 4, 5].map((n) => [String(n), () => setSelectedStance(n as Stance)]),
  ) as Bindings;

  const bindings = (): Bindings => ({
    j: () => move(1),
    "<Down>": () => move(1),
    k: () => move(-1),
    "<Up>": () => move(-1),
    gg: () => moveTo(0),
    G: () => moveTo(rows.length - 1),
    "<C-d>": () => move(halfPage()),
    "<C-u>": () => move(-halfPage()),
    "<CR>": enterSelected,
    i: () => editRow("start"),
    I: () => editRow("start"),
    a: () => editRow("end"),
    A: () => editRow("end"),
    e: () => editRow(false, "start"),
    o: focusComposer,
    O: focusComposer,
    b: editBody,
    l: openFold,
    "<Right>": openFold,
    zo: openFold,
    h: closeFold,
    "<Left>": closeFold,
    zc: closeFold,
    za: toggleFold,
    zR: openAllVisible,
    zM: closeAll,
    s: () => void capture(),
    "<Space>": () => openSwitcher("go"),
    ";": () => openSwitcher("go"),
    "<C-6>": alternate,
    N: () => openSwitcher("child"),
    "-": () => void back(),
    _: goUp,
    F: openIn,
    t: () => void recordFocus(),
    T: () => void toggleTracking(),
    H: () => void hideSidebar(),
    q: () => void leave(),
    f: () => selected && openSwitcher("file", selected.id),
    m: moveSelected,
    dd: () => void unfileSelected(),
    D: () => void deleteSelected(),
    u: () => void undoRedo("undo"),
    "<C-r>": () => void undoRedo("redo"),
    "<D-z>": () => void undoRedo("undo"),
    "<D-Z>": () => void undoRedo("redo"),
    yy: yank,
    gx: openAsset,
    ...stanceKeys,
    "0": () => setSelectedStance(null),
    ":": openCommand,
    "?": () => (overlay = overlay?.kind === "help" ? null : { kind: "help" }),
    "<Esc>": escape,
  });

  const seq = new KeySeq(bindings, (p) => (pending = p));

  function onKeydown(e: KeyboardEvent): void {
    const t = e.target as HTMLElement | null;
    if (t?.closest?.(".cm-editor") || t?.tagName === "INPUT" || t?.tagName === "TEXTAREA") return;
    if (overlay?.kind === "help") {
      if (e.key === "Escape" || e.key === "?" || e.key === "q") {
        e.preventDefault();
        closeOverlay();
      }
      return;
    }
    if (overlay?.kind === "cycle") return; // driven by ⌥Tab from main
    const tok = keyToken(e);
    if (tok && seq.feed(tok)) e.preventDefault();
  }

  // ---- main-process signals --------------------------------------------------------------
  function onCycle(c: CyclePhase): void {
    const n = stack.length;
    if (c.phase === "start") {
      if (n === 0) return;
      // Start on the first thread in the stack that isn't the one on screen.
      const first = Math.max(0, stack.findIndex((t) => t.id !== current?.id));
      overlay = { kind: "cycle", index: c.delta > 0 ? first : n - 1 };
    } else if (c.phase === "step") {
      if (overlay?.kind === "cycle" && n) overlay = { kind: "cycle", index: (overlay.index + c.delta + n) % n };
    } else if (c.phase === "commit") {
      if (overlay?.kind !== "cycle") return;
      const target = stack[overlay.index];
      overlay = null;
      if (target) switchTo(target.id);
    } else if (overlay?.kind === "cycle") {
      overlay = null;
    }
  }

  async function onSummon(t: SummonTarget): Promise<void> {
    await tick();
    if (t.kind === "composer") {
      quick = !!t.quick;
      if (editing) editorRef?.commit(); // an in-place edit saves before you move to the box
      // In a thread, ⌥Space means "write". At the top (All threads) it means "navigate": normal
      // mode on the outline, j/k across threads; o still writes if you want a threadless entry.
      if (current) focusComposer();
      else {
        overlay = null;
        if (!selRow) selectedKey = rows[0]?.key ?? null;
        focusRoot();
      }
    } else if (t.kind === "caption") {
      overlay = null;
      selectEntry(t.entry);
      const r = rows.find((x) => x.entry.id === t.entry);
      if (r) editing = { kind: "entry", key: r.key, id: t.entry, insert: "start" };
    } else if (t.kind === "switcher") {
      openSwitcher("go");
    } else if (editing) {
      editorRef?.focus();
    } else if (overlay?.kind === "switcher" || overlay?.kind === "command") {
      // its input keeps focus
    } else {
      focusRoot();
    }
  }

  // ---- mode line ---------------------------------------------------------------------------
  /** Sync, in a word: quiet when all is well, amber when this device is cut off. */
  const syncTitle = $derived.by(() => {
    const s = store.sync;
    const waiting = s.pending ? `${s.pending} waiting to send` : "nothing waiting";
    if (s.state === "online") return s.pending ? `Sending ${s.pending} to neutron` : "Synced with neutron";
    if (s.state === "connecting") return `Connecting to neutron, ${waiting}`;
    const heard = s.lastSync ? ago(s.lastSync, now) : null;
    return `Offline, ${waiting}${heard ? `, last heard from ${heard === "now" ? "just now" : `${heard} ago`}` : ""}`;
  });
  const modeLabel = $derived.by(() => {
    if (overlay?.kind === "command") return "CMD";
    if (overlay?.kind === "switcher") return "FIND";
    if (overlay?.kind === "cycle") return "SWITCH";
    if (overlay?.kind === "help") return "HELP";
    if (editing) return vimMode === "insert" ? "INSERT" : "EDIT";
    if (composerFocused) return vimMode === "insert" ? "INSERT" : "WRITE";
    return "NORMAL";
  });
  const modeTone = $derived(
    modeLabel === "NORMAL"
      ? "bg-muted text-foreground/80"
      : modeLabel.includes("INS") || modeLabel === "INSERT"
        ? "bg-primary text-primary-foreground"
        : "bg-accent text-primary",
  );

  onMount(() => {
    composer = createEditor(composerEl, {
      placeholder: "Write an entry…",
      hooks: {
        submit: () => void submitComposer(),
        leave: () => toOutline(),
        discard: () => {
          if (composer) setDoc(composer, "");
          quick = false;
          focusRoot();
        },
        mode: (m) => (vimMode = m),
        focus: (f) => {
          composerFocused = f;
          if (!f) mention = null;
        },
        cursor: watchMention,
        keys: [
          ...[1, 2, 3, 4, 5].map((n) => ({
            key: `Mod-${n}`,
            run: () => ((stance = stance === n ? null : (n as Stance)), true),
          })),
          { key: "Mod-0", run: () => ((stance = null), true) },
          { key: "Mod-t", run: () => (openSwitcher("dest"), true) },
          { key: "Mod-Shift-t", run: () => ((extraDests = []), true) },
        ],
      },
    });

    // The # picker's keys, ahead of vim and CodeMirror while it's open.
    composerEl.addEventListener(
      "keydown",
      (e) => {
        if (!mention || e.metaKey || e.altKey) return;
        const n = mentionItems.length;
        const down = e.key === "ArrowDown" || (e.ctrlKey && (e.key === "n" || e.key === "j"));
        const up = e.key === "ArrowUp" || (e.ctrlKey && (e.key === "p" || e.key === "k"));
        if (down || up) {
          if (n) mentionSel = (mentionSel + (down ? 1 : -1) + n) % n;
        } else if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && !e.ctrlKey) {
          if (!n) return;
          void acceptMention(mentionItems[mentionSel]);
        } else if (e.key === "Escape" && !e.shiftKey) {
          mentionDismissed = mention.from;
          mention = null;
        } else return;
        e.preventDefault();
        e.stopPropagation();
      },
      { capture: true },
    );

    // Esc in an empty entry box goes straight to the outline (nothing to edit in normal mode).
    composerEl.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Escape" || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
        if (!composer || composer.state.doc.length > 0) return;
        e.preventDefault();
        e.stopPropagation();
        exitInsert(composer);
        toOutline();
      },
      { capture: true },
    );


    window.sidebar.onSummon((t) => void onSummon(t));
    window.sidebar.onCycle(onCycle);
    // Leaving with ⇧Esc: put away transient popups (finder, command line, help); editors and the
    // composer keep their state for when you come back.
    // Leaving (⇧Esc, ⌥Space, :q): coming back should land in normal mode. Popups close, an open
    // inline editor saves and closes, and the composer keeps its draft but gives up focus.
    window.sidebar.onYielding(() => {
      if (overlay && overlay.kind !== "cycle") overlay = null;
      quick = false;
      if (editing) editorRef?.commit();
      focusRoot();
    });
    window.sidebar.onWindowFocus((f) => (windowFocused = f));
    // The DOM knows when we really have the keyboard (including a click on the panel, which
    // Electron's focus events miss).
    const setFocus = (f: boolean) => {
      windowFocused = f;
      window.sidebar.reportFocus(f);
    };
    window.addEventListener("focus", () => setFocus(true));
    window.addEventListener("blur", () => setFocus(false));
    window.sidebar.reportFocus(document.hasFocus());
    window.sidebar.onStatus((s) => (status = s));
    window.sidebar.onCaptured((entry) => {
      recordCapture(entry);
      selectEntry(entry);
      flash("Captured");
    });
    void window.sidebar.status().then((s) => (status = s));
    void store.init().then(() => {
      if (!tracking) viewId = store.model.current?.id ?? null; // start where you last were
      if (!store.model.entries.size) openSwitcher("go");
      else focusRoot();
    });
    const clockTimer = setInterval(() => (now = Date.now()), 30_000);
    return () => {
      clearInterval(clockTimer);
      composer?.destroy();
    };
  });
</script>

<svelte:window onkeydown={onKeydown} />

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
  bind:this={rootEl}
  tabindex="-1"
  class="relative flex h-screen flex-col bg-sidebar text-xs/relaxed text-sidebar-foreground outline-none select-none
    {status?.side === 'left' ? 'border-r' : 'border-l'} border-sidebar-border"
>
  <!-- header: where you are, and the stack behind you. Names wrap rather than clip. -->
  <header class="shrink-0 px-2 pt-1.5 pb-1">
    <div class="flex items-start gap-1.5">
      {#if head}
        <h1 class="line-clamp-2 min-w-0 flex-1 text-sm font-semibold break-words text-foreground">{head.title}</h1>
        {#if head.state === "resolved"}
          <span class="mt-0.5 text-[0.625rem] text-muted-foreground">{head.outcome === "done" ? "done" : "let go"}</span>
        {/if}
        <span class="mt-0.5 rounded-sm bg-muted px-1 text-[0.625rem] tabular-nums text-muted-foreground" title="entries">{topCount}</span>
      {:else}
        <h1 class="flex-1 text-sm font-semibold text-muted-foreground">All threads</h1>
        <span class="mt-0.5 text-[0.625rem] text-muted-foreground/70"
          >{rootCount} thread{rootCount === 1 ? "" : "s"}{unfiledCount ? `, ${unfiledCount} in no thread` : ""}</span
        >
      {/if}
      <button
        class="mt-px shrink-0 rounded-sm p-0.5 {tracking
          ? 'bg-emerald-500/10 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-400'
          : 'text-muted-foreground hover:bg-muted'}"
        title={tracking ? "Focus tracking on (T to turn off)" : "Focus tracking off (T to turn on, t to record by hand)"}
        onclick={() => void toggleTracking()}
        >{#if tracking}<Timer class="size-3.5" />{:else}<TimerOff class="size-3.5" />{/if}</button
      >
    </div>
    {#if !tracking && focused && focused.id !== current?.id}
      <div class="mt-0.5 flex min-w-0 items-center gap-1 text-[0.625rem] text-muted-foreground">
        <span class="shrink-0 text-muted-foreground/70">still in</span>
        <button class="min-w-0 truncate rounded-sm bg-muted/60 px-1 hover:bg-muted hover:text-foreground" onclick={() => switchTo(focused.id)}
          >{titleOf(focused)}</button
        >
        <span class="flex shrink-0 items-center gap-1 text-muted-foreground/70"><Keys keys="t" class="h-3.5" />here instead</span>
      </div>
    {/if}
    {#if parents.length}
      <div class="mt-0.5 flex min-w-0 items-center gap-1 text-[0.625rem] text-muted-foreground">
        <span class="shrink-0 text-muted-foreground/70">in</span>
        {#each parents as p (p.id)}
          <button class="min-w-0 truncate rounded-sm bg-muted/60 px-1 hover:bg-muted hover:text-foreground" onclick={() => switchTo(p.id)}
            >{p.title}</button
          >
        {/each}
        <Keys keys="_" class="h-3.5 shrink-0" />
      </div>
    {/if}
    {#if behind.length}
      <div
        class="mt-1 flex min-w-0 flex-wrap items-center gap-1 text-xs text-muted-foreground"
        title="Option-Tab: hold Option and tap Tab to walk this stack. Control-6: back to the previous thread. Space: find."
      >
        <Keys keys="⌥⇥" />
        {#each behind as t, i (t.id)}
          <button
            class="max-w-full truncate rounded-sm px-1 hover:bg-muted hover:text-foreground {i === 0 ? 'bg-muted text-foreground/80' : 'bg-muted/50'}"
            onclick={() => switchTo(t.id)}>{t.title}</button
          >
        {/each}
      </div>
    {/if}
  </header>

  <!-- thread notes (the thread entry's own body) -->
  {#if current && (body || editing?.kind === "body")}
    <section class="shrink-0 px-2 pb-1.5">
      {#if editing?.kind === "body" && editing.id === current.id}
        <Editor
          bind:this={editorRef}
          doc={head?.text ?? ""}
          insert="end"
          onsave={(t) => void saveEdit(t)}
          oncancel={cancelEdit}
          onmode={(m) => (vimMode = m)}
        />
      {:else}
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
        <div class="prose-entry line-clamp-6 text-xs/relaxed text-foreground/80" ondblclick={editBody}>
          {@html renderMarkdown(body)}
        </div>
      {/if}
    </section>
  {/if}

  <!-- the log: an outline of this thread (or of everything, at the top) -->
  <main bind:this={logEl} class="scroll-quiet min-h-0 flex-1 overflow-y-auto border-t border-border px-0.5 py-1">
    {#if !rows.length}
      <div class="space-y-1 px-1.5 py-2 text-muted-foreground">
        {#if current}
          <p class="flex gap-3"><span><Keys keys="o" /> write</span><span><Keys keys="N" /> sub-thread</span></p>
        {:else}
          <p>No threads yet.</p>
          <p><Keys keys="Space" /> find or create a thread</p>
          <p><Keys keys="?" /> all keys</p>
        {/if}
      </div>
    {/if}
    {#each rows as row, i (row.key)}
      {#each layout.before.get(i) ?? [] as m (m.key)}
        {@render focusMark(m)}
      {/each}
      {#if !current && row.depth === 0 && sectionStart(i)}
        <div class="px-2 pt-2 pb-0.5 text-[0.625rem] font-medium text-foreground/70 first:pt-0.5">
          {row.thread ? "Threads" : "No thread"}
        </div>
      {/if}
      {#if dayBreak(i)}
        <div class="px-2 pt-1 pb-0.5 text-[0.625rem] font-medium tracking-wide text-muted-foreground/70 uppercase">
          {dayLabel(row.entry.createdAt)}
        </div>
      {/if}
      <div data-row={row.key}>
        <EntryView
          entry={row.entry}
          rev={store.rev}
          context={row.context}
          depth={row.depth}
          threadRow={row.thread}
          expanded={row.expanded}
          selected={row.key === selRow?.key}
          focused={windowFocused && !composerFocused && !overlay}
          onselect={() => {
            selectedKey = row.key;
            focusRoot();
          }}
          ontoggle={() => setOpen(row.key, !row.expanded)}
          onjump={switchTo}
          editor={editing?.kind === "entry" && editing.key === row.key ? entryEditor : undefined}
        />
        {#if openAndEmpty(i)}
          <div class="flex gap-1.5 px-1.5 pb-0.5 text-muted-foreground/60">
            <div class="w-8 shrink-0"></div>
            <div class="flex items-center gap-1" style:padding-left="{(row.depth + 1) * 12}px">
              <span class="mr-1.5 italic">Empty</span><Keys keys="↵" />go in to write
            </div>
          </div>
        {/if}
      </div>
    {/each}
    {#each layout.after as m (m.key)}
      {@render focusMark(m)}
    {/each}
  </main>

  {#snippet focusMark(m: Mark)}
    {#if m.day}
      <div class="px-2 pt-1 pb-0.5 text-[0.625rem] font-medium tracking-wide text-muted-foreground/70 uppercase">
        {dayLabel(m.day)}
      </div>
    {/if}
    <div class="flex items-center gap-1.5 px-1.5 py-px text-[0.625rem] text-muted-foreground/70">
      <div class="w-8 shrink-0 tabular-nums text-muted-foreground/60">{clock(m.span.start)}</div>
      <div class="flex min-w-0 flex-1 items-center gap-1">
        <Timer class="size-3 shrink-0" />
        {#if m.span.end}
          <span class="shrink-0">Focused for {duration(Date.parse(m.span.end) - Date.parse(m.span.start))}, then</span>
          {#if m.span.how === "switch" && m.span.to}
            {@const to = m.span.to}
            <Badge variant="outline" class="h-4 max-w-40 min-w-0 shrink cursor-default rounded-sm px-1 font-normal hover:bg-muted" onclick={() => switchTo(to)}
              ><span class="truncate">{titleOf(store.model.get(to))}</span></Badge
            >
          {:else}
            <span class="shrink-0">{m.span.how === "idle" ? "away" : "no thread"}</span>
          {/if}
        {:else}
          <span>{now - Date.parse(m.span.start) < 60_000 ? "Focused now" : `Focused, ${duration(now - Date.parse(m.span.start))} so far`}</span>
        {/if}
      </div>
    </div>
  {/snippet}

  {#snippet entryEditor()}
    {#if editing?.kind === "entry"}
      <Editor
        bind:this={editorRef}
        doc={store.model.get(editing.id)?.text ?? ""}
        insert={editing.insert}
        cursor={editing.cursor}
        placeholder="Caption…"
        onsave={(t) => void saveEdit(t)}
        oncancel={cancelEdit}
        onmode={(m) => (vimMode = m)}
        onboundary={handoff}
        hasneighbor={(dir) => !!rows[selIndex + dir] && !rows[selIndex + dir]!.thread}
      />
    {/if}
  {/snippet}

  <!-- composer -->
  <footer class="relative shrink-0 border-t border-border px-2 pt-1.5 pb-1 {composerFocused ? 'bg-muted/50' : ''}">
    {#if mention && (mentionItems.length || !mention.query)}
      <!-- the # picker, anchored above the entry box -->
      <div class="absolute inset-x-1.5 bottom-full z-20 mb-1 overflow-hidden rounded-lg border bg-popover py-0.5 text-popover-foreground shadow-lg">
        {#each mentionItems as item, i (item.kind === "thread" ? item.entry.id : item.kind)}
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
          <div
            class="mx-0.5 flex items-center gap-1.5 rounded-sm px-1.5 py-0.5 {i === mentionSel ? 'bg-accent text-foreground' : 'text-foreground/80'}"
            onmousedown={(e) => {
              e.preventDefault();
              void acceptMention(item);
            }}
          >
            {#if item.kind === "stance"}
              <Gauge class="size-3 shrink-0 text-muted-foreground" />
              <span class="min-w-0 flex-1 truncate">{item.current ? "Clear stance" : `Stance ${item.value}`}</span>
            {:else if item.kind === "create"}
              <Plus class="size-3 shrink-0 text-primary" />
              <span class="min-w-0 flex-1 truncate">New thread “{item.name}”</span>
            {:else}
              <span class="min-w-0 flex-1 truncate">{titleOf(item.entry)}</span>
              {#if item.added}<span class="flex shrink-0 items-center gap-0.5 text-[0.625rem] text-muted-foreground"
                  ><X class="size-3" />remove</span
                >{/if}
            {/if}
          </div>
        {/each}
        {#if !mention.query}
          <div class="flex items-center gap-1 border-t border-border px-2 pt-1 pb-0.5 text-[0.625rem] text-muted-foreground/70">
            <Keys keys="#1" class="h-3.5" />to<Keys keys="#5" class="h-3.5" />set stance
          </div>
        {/if}
      </div>
    {/if}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div bind:this={composerEl} class="max-h-40 min-h-[18px] overflow-y-auto" onclick={() => composer?.focus()}></div>
    <div class="mt-1 flex min-w-0 flex-wrap items-center gap-1 text-[0.625rem] text-muted-foreground">
      <ArrowRight class="size-3 text-muted-foreground/70" />
      {#each destChips as d, i (d.id)}
        {#if extraDests.includes(d.id)}
          <button
            class="flex max-w-36 min-w-0 items-center gap-0.5 rounded-sm bg-muted py-px pr-0.5 pl-1 text-foreground/80 hover:bg-accent"
            title="Remove"
            onclick={() => removeDest(d.id)}><span class="truncate">{d.title}</span><X class="size-3 shrink-0 opacity-60" /></button
          >
        {:else}
          <span class="max-w-36 truncate rounded-sm px-1 {i === 0 ? 'bg-secondary text-primary' : 'bg-muted text-foreground/80'}"
            >{d.title}</span
          >
        {/if}
      {:else}
        <span class="italic">unfiled</span>
      {/each}
      {#if composerFocused}
        <span class="flex items-center gap-1 px-1 text-muted-foreground/70"><Keys keys="#" class="h-3.5" />thread or stance</span>
      {/if}
      <span class="flex-1"></span>
      {#if stance}
        <button
          class="flex items-center gap-0.5 rounded-sm py-px pr-0.5 pl-1 tabular-nums hover:opacity-80 {STANCE_TONE[stance]}"
          title="Clear stance"
          onclick={() => (stance = null)}>stance {stance}<X class="size-3 opacity-60" /></button
        >
      {/if}
      {#if composerFocused}<Keys keys="⌘↵" />{/if}
    </div>
  </footer>

  <!-- mode line / command line -->
  <div class="flex h-5 shrink-0 items-center gap-1.5 border-t border-border px-1.5 text-[0.625rem] text-muted-foreground">
    {#if overlay?.kind === "command"}
      <span class="text-foreground">:</span>
      <input
        bind:this={commandEl}
        bind:value={commandText}
        onkeydown={onCommandKey}
        spellcheck="false"
        class="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none"
      />
    {:else}
      {#if windowFocused}
        <span class="rounded-sm px-1 font-semibold tracking-wide {modeTone}">{modeLabel}</span>
      {:else}
        <span class="flex h-4 items-center gap-1 rounded-sm bg-muted pr-1.5 pl-0.5 font-medium whitespace-nowrap text-muted-foreground"
          ><Keys keys="⌥Space" class="h-3.5 bg-background/60" />{current ? "to write" : "to focus"}</span
        >
      {/if}
      <span class="min-w-0 flex-1 truncate {message?.tone === 'warn' ? 'text-amber-600 dark:text-amber-400' : 'text-foreground/80'}">{#if message}<Rich text={message.text} />{/if}</span>
      {#if pending}<span class="text-foreground">{pending}</span>{/if}
      {#if unfiledCount && current}
        <button class="text-muted-foreground hover:text-foreground" title="- / q to the top" onclick={() => void leave()}
          >{unfiledCount} in no thread</button
        >
      {/if}
      {#if status && status.native && !status.trusted}
        <span class="text-amber-600 dark:text-amber-400" title="Grant Accessibility to Electron to keep windows clear">AX off</span>
      {/if}
      {#if store.sync.state !== "off"}
        <span
          class="flex items-center gap-0.5 {store.sync.state === 'offline' ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground/60'}"
          title={syncTitle}
          >{#if store.sync.state === "offline"}<CloudOff class="size-3" />{:else if store.sync.pending}<CloudUpload
              class="size-3"
            />{:else}<Cloud class="size-3" />{/if}{#if store.sync.pending}<span class="tabular-nums">{store.sync.pending}</span>{/if}</span
        >
      {/if}
      <button
        class="hover:text-foreground"
        title="Option-P"
        onclick={async () => (status = await window.sidebar.setLayout({ pinned: !status?.pinned }))}
        >{status?.pinned ? "pinned" : "floating"}</button
      >
      <button title="Keys (?)" onclick={() => (overlay = overlay?.kind === "help" ? null : { kind: "help" })}
        ><Keys keys="?" class="cursor-pointer hover:bg-accent" /></button
      >
    {/if}
  </div>

  <!-- overlays sit over the log -->
  {#if overlay?.kind === "switcher" || overlay?.kind === "cycle"}
    <div class="absolute inset-x-1.5 top-9 bottom-7 z-10 flex flex-col">
      <Switcher
        purpose={overlay.kind === "cycle" ? "cycle" : overlay.purpose}
        unfiled={overlay.kind === "switcher" && overlay.purpose === "go" && current ? unfiledCount : 0}
        parentTitle={head?.title}
        items={overlay.kind === "cycle"
          ? stack
          : overlay.purpose === "dest"
            ? threads.filter((t) => !dests.includes(t.id))
            : overlay.purpose === "in"
              ? inItems
              : overlay.purpose === "up"
                ? upItems
                : overlay.purpose === "file" || overlay.purpose === "move"
                  ? fileItems
                  : threads}
        marked={overlay.kind === "switcher" && overlay.purpose === "in" && current ? new Set(current.filings.keys()) : undefined}
        currentId={current?.id}
        cycleIndex={overlay.kind === "cycle" ? overlay.index : 0}
        {now}
        onchoose={(id) => void chooseThread(id)}
        oncreate={(n) => void createFromSwitcher(n)}
        onclose={closeOverlay}
      />
    </div>
  {:else if overlay?.kind === "help"}
    <div class="absolute inset-x-1.5 top-9 bottom-7 z-10">
      <Help />
    </div>
  {/if}
</div>
