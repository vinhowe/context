// What the whole window shares besides the model: the overlay that's up, the in-place editor,
// the mode line's message, and the window's own status. Components, key bindings and main's
// signals all read and write it here.
import { tick } from "svelte";
import type { EditorView } from "@codemirror/view";
import type { Span } from "$shared/buffers";
import type { Id, Stance } from "$shared/model";
import type { LayoutChange, SidebarStatus } from "$shared/ipc";
import { enterInsert, type VimMode } from "./editor";

/** Where a new line is open at Today: in the day's, the week's or the month's rows, after the row
 *  `at` (before it with `before`), or first when there's no row to go by (o on the heading). */
/** What the thread finder is open for (pickers.ts says what each one lists and does), and what's
 *  typed in it to begin with (a name several threads share, to choose among: names.ts). */
export type Switch = (
  | { purpose: "go" | "command" | "dest" | "child" | "up" }
  /** F: these threads put in another. */
  | { purpose: "in"; threads: Id[] }
  | { purpose: "file"; entries: Id[] }
  | { purpose: "move"; entries: { id: Id; from: Id }[] }
  /** Merge a duplicate/overlapping thread into another thread. */
  | { purpose: "merge"; source: Id }
  /** Inline rename prompt for a thread inside Switcher.svelte. */
  | { purpose: "rename"; thread: Id }
  /** gf: switch to another thread this entry is in, with it selected. */
  | { purpose: "parent"; entry: Id; parents: Id[] }
) & { query?: string };

type Overlay =
  | ({ kind: "switcher"; back: "root" | "composer" } & Switch)
  | { kind: "cycle"; index: number }
  | { kind: "help" }
  /** :names: which threads' first lines are names (NamesPicker.svelte). */
  | { kind: "names" }
  /** The : command line; c, >, X and P open it with a line to edit, for the entry they were
   *  pressed on (P: as filed in the thread it's shown under). */
  | { kind: "command"; text?: string; entry?: Id; thread?: Id | null }
  /** The / line (`deep`) or g/, on a thread's filter (`place` null: Today's). */
  | { kind: "filter"; place: Id | null; deep: boolean };

/** A row being written in place (o / O: newrow.ts). */
export interface NewRow {
  kind: "new";
  /** The thread it goes in: one that's made, glance's period (made as it's kept), or none. */
  into: { thread: Id } | { span: Span; day: string } | null;
  /** The entry it goes after (`before`: before) in that thread's order; none: last (first). */
  anchor: Id | null;
  before: boolean;
  /** Drawn after the line with this key (`above`: before it; none: at the end), this far in. */
  at: string | null;
  above: boolean;
  depth: number;
  /** The container line (section heading or row key) this row is written inside, opened when kept. */
  parent?: string;
  /** What's written in it so far, when it's moved (Tab / ⇧Tab) before it's kept. */
  text?: string;
  /** What # has said for it (rowchoices.ts), applied as it's kept. */
  choices?: RowChoices;
}

/** A row being written's # choices, as the entry box keeps its draft's. */
export interface RowChoices {
  extra: Id[];
  stance: Stance | null;
  /** #pin's term, as typed. */
  pin: string | null;
  today: boolean;
}

type Editing =
  | { kind: "entry"; key: string; id: Id; insert: "start" | "end" | false; cursor?: "start" | "end" }
  | { kind: "body"; id: Id }
  | NewRow;

type Tone = "info" | "warn";

class Ui {
  /** A pane of Context's side panel (packages/context), not the sidebar: no window of its own to
   *  summon, dock or float, held in one place, and no time lines in the log. */
  bare = false;
  /** Mounted inside the primary Context window (#context): full outliner without edge-strip window controls. */
  inContextWindow = false;
  overlay = $state<Overlay | null>(null);
  editing = $state<Editing | null>(null);
  /** The open in-place editor (an entry, or the thread's notes), so it can be saved from outside. */
  editor = $state<{ focus: () => void; commit: () => void } | null>();
  message = $state<FlashMessage | null>(null);
  status = $state<SidebarStatus | null>(null);
  windowFocused = $state(document.hasFocus());
  /** How far down the content starts: below a notification banner over the window (main says). */
  inset = $state(0);
  /** Entries open in writing windows (main/writing.ts): their rows say so, and aren't edited here. */
  writing = $state<string[]>([]);
  composerFocused = $state(false);
  /** The challenge whose answer line is open under its row (AnswerLine.svelte): X, or its
   *  notification clicked. */
  answering = $state<Id | null>(null);
  vimMode = $state<VimMode>("normal");
  /** A key sequence in progress (gg, dd, z…), shown in the mode line. */
  pending = $state("");
  now = $state(Date.now());
  /** The outline's keyboard home: normal mode has focus when this does. */
  root = $state<HTMLElement>();
  /** The entry box. */
  composer = $state.raw<EditorView>();
}

export const ui = new Ui();

interface FlashOptions {
  tone?: Tone;
  /** Promote to a floating toast above the composer (destructive/undoable mutations & real errors). */
  toast?: boolean;
  /** Include a clickable Figma-style Undo button on the floating toast. */
  undo?: boolean;
}

interface FlashMessage {
  text: string;
  tone: Tone;
  toast: boolean;
  undo: boolean;
}

let flashTimer: ReturnType<typeof setTimeout> | undefined;
export function flash(text: string, opts: Tone | FlashOptions = "info"): void {
  const normalized: FlashOptions = typeof opts === "string" ? { tone: opts } : opts;
  const isToast = normalized.toast ?? false;
  ui.message = {
    text,
    tone: normalized.tone ?? "info",
    toast: isToast,
    undo: normalized.undo ?? false,
  };
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => (ui.message = null), isToast ? 4200 : 2600);
}

export function focusRoot(): void {
  ui.root?.focus();
}

export function focusComposer(): void {
  const composer = ui.composer;
  if (!composer) return;
  ui.overlay = null;
  composer.focus();
  enterInsert(composer);
}

/** Close the overlay and go back to where it was opened from. */
export function closeOverlay(): void {
  const back = ui.overlay?.kind === "switcher" ? ui.overlay.back : "root";
  ui.overlay = null;
  void tick().then(() => {
    if (back === "composer") focusComposer();
    else focusRoot();
  });
}

export function toggleHelp(): void {
  ui.overlay = ui.overlay?.kind === "help" ? null : { kind: "help" };
}

/** Esc in normal mode only closes things; ⇧Esc (handled in main) leaves the app. */
export function escape(): void {
  if (ui.overlay) closeOverlay();
  else flash("[[⇧Esc]] to go back to your app");
}

/** Dock, hide, side, width: main applies it and answers with where things stand. */
export async function setLayout(change: LayoutChange): Promise<void> {
  ui.status = await window.sidebar.setLayout(change);
}
