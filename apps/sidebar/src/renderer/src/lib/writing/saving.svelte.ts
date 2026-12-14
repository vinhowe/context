// A writing tab's text and the log (WritingTab.svelte, one each): saved as an edit after a pause in
// typing, when the window loses the keyboard, and as the tab closes, so closing loses nothing. A save
// from somewhere else (another device, the sidebar) comes in as it is when nothing's unsaved here;
// with unsaved typing, it says so and asks rather than overwrite either. Its own saves, coming
// back from the log, are known as its own: they never move the cursor.
import type { EditorView } from "@codemirror/view";
import * as act from "../actions";
import { setDoc } from "../editor";
import { store } from "../store.svelte";

/** Typing pauses this long (ms) before it's saved. */
const PAUSE_MS = 1200;

export class Saving {
  /** The text as last saved from here, or taken from the log. */
  saved = $state("");
  /** Typed and not saved yet. */
  dirty = $state(false);
  /** Saved elsewhere while there was unsaved typing here: that text. */
  elsewhere = $state<string | null>(null);
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Saved from here and not back from the log yet: when they come back, they're ours. */
  private sent: string[] = [];
  private view: EditorView | undefined;
  private entry = "";

  /** What was typed in this entry's window and not saved, last time (null: nothing). */
  unsaved(entry: string): string | null {
    try {
      return localStorage.getItem(keyOf(entry));
    } catch {
      return null;
    }
  }

  start(view: EditorView, entry: string, text: string): void {
    this.view = view;
    this.entry = entry;
    this.saved = text;
  }

  /** Cancel pending autosave and release editor/history references on tab unmount. */
  dispose(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.view = undefined;
    this.sent.length = 0;
  }

  /** The text changed here: save it after a pause (and keep it on this device meanwhile, so
   *  quitting before the pause loses nothing). */
  typed(text: string): void {
    this.dirty = text !== this.saved;
    keep(this.entry, this.dirty ? text : null);
    clearTimeout(this.timer);
    if (this.dirty) this.timer = setTimeout(() => void this.save(), PAUSE_MS);
  }

  /** Save now, if there's anything to. */
  async save(): Promise<void> {
    clearTimeout(this.timer);
    const text = this.view?.state.doc.toString();
    if (text === undefined || text === this.saved || this.elsewhere !== null) return;
    this.saved = text;
    this.dirty = false;
    this.sent.push(text);
    if (this.sent.length > 32) this.sent.splice(0, this.sent.length - 32);
    await act.editText(this.entry, text);
    keep(this.entry, null);
  }

  /** The log has the entry as `text` now: take it, unless there's unsaved typing (then ask). */
  heard(text: string): void {
    // One of ours, coming back (and any older ones it overtook): nothing to take in.
    const ours = this.sent.indexOf(text);
    if (ours >= 0) {
      this.sent.splice(0, ours + 1);
      return;
    }
    if (text === this.saved || !this.view) return;
    if (this.dirty) {
      this.elsewhere = text;
      return;
    }
    this.saved = text;
    setDoc(this.view, text);
    this.dirty = false;
  }

  /** Changed elsewhere: take that text (what's typed here goes), or keep what's here (saved over it). */
  resolve(take: boolean): void {
    const theirs = this.elsewhere;
    this.elsewhere = null;
    if (theirs === null || !this.view) return;
    if (take) {
      this.saved = theirs;
      setDoc(this.view, theirs);
      this.dirty = false;
    } else {
      this.saved = theirs; // (so saving now writes what's here over it)
      this.dirty = true;
      void this.save();
    }
  }
}

const keyOf = (entry: string): string => `sidebar.writing.${entry}`;

/** What's typed in an entry's window and not saved yet (null: nothing). */
function keep(entry: string, text: string | null): void {
  try {
    if (text === null) localStorage.removeItem(keyOf(entry));
    else localStorage.setItem(keyOf(entry), text);
  } catch {
    /* kept for this session only */
  }
}

/** Whether the entry has text worth keeping (a window opened from an empty entry box makes one). */
export const isEmpty = (entry: string): boolean => !store.model.get(entry)?.text.trim();
