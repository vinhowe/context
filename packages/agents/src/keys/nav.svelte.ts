/**
 * Where the keyboard is: the active region, each region's cursor, the pending keys, and the
 * prompts that take the next key. Regions and editors register themselves while mounted, so a
 * key can only reach what is on screen.
 */
import { untrack } from "svelte";
import { copy, plain, type Text } from "../lib/copy";
import { SvelteMap } from "svelte/reactivity";

import * as Cursor from "./cursor";
import { EMPTY, fuzzyFilter, hasBlockingModal, type FuzzyMatch, type Pending } from "@context/ui/keys";
import type { Action, GlobalAction, ListAction, Region, RegionAction } from "./keymap";
import { pickerStep, type Picker, type PickerItem, type PickerSpec } from "./picker";

export interface RegionSpec {
  /** The entries in screen order. Read inside the getter so the cursor tracks changes. */
  ids(): readonly string[];
  /** Keep the cursor on the last entry as entries arrive, once it is there. */
  readonly follow?: boolean;
  /** Bring an entry into view after the reader moves to it. */
  reveal?(id: string): void;
  readonly actions?: Partial<Record<RegionAction, (id: string | null, count: number) => void>>;
  /**
   * Comes and goes on its own, like a request. When it goes, the keyboard settles where it fell
   * back to, so the next one to appear cannot take the keyboard.
   */
  readonly transient?: boolean;
  /**
   * Host-owned external region (e.g. a custom sidebar tree with its own key scope). Excluded from
   * passive FALLBACK when another view unmounts; activated only by explicit `focus()` / `H` / `L`.
   */
  readonly onActivate?: () => void;
}

export interface EditorHandle {
  /** Focus the editor and put it in insert mode. */
  enter(): void;
}

/** What an editor's owner can do with it, handed over once it's mounted (Editor's `onready`). */
export interface EditorControls extends EditorHandle {
  /** Submit what is written, as the Send button does. Pass `true` for the alternate submit action. */
  submitNow(alternate?: boolean): void;
  /** Replace the editor's document text. */
  setText(next: string): void;
  /** Read the editor's current document text. */
  getText(): string;
}

type GlobalHandler = (count: number) => void;

/** Regions in screen order, for H and L. */
const ORDER: readonly Region[] = ["sidebar", "issues", "providers", "form", "transcript", "requests"];
/** Where the keyboard goes when the region it was in leaves the screen. */
const FALLBACK: readonly Region[] = ["transcript", "issues", "providers", "form", "sidebar", "requests"];

export class Nav {
  #requested = $state<Region>("transcript");
  #cursors = $state<Record<Region, Cursor.Cursor>>({
    sidebar: Cursor.START,
    transcript: Cursor.END,
    requests: Cursor.START,
    form: Cursor.START,
    issues: Cursor.START,
    providers: Cursor.START,
  });
  readonly #regions = new SvelteMap<Region, RegionSpec>();
  readonly #globals = new SvelteMap<GlobalAction, GlobalHandler>();
  /** Where each cursor's entry was last seen, so a vanished entry lands on its real neighbour. */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a cache written while cursors are read; reactive, it would loop
  readonly #seen = new Map<Region, number>();
  #composer = $state<EditorHandle | null>(null);
  #root: HTMLElement | null = null;
  #surfaceFocus: (() => boolean) | null = null;

  pending = $state<Pending>(EMPTY);
  help = $state(false);
  /** A yes/no question that takes the next key: `y` runs it, any other key cancels. */
  confirm = $state<{ readonly message: Text; readonly run: () => void } | null>(null);
  /** A one-line note for the status line, cleared by the next key. */
  message = $state<Text | null>(null);
  /** The open picker (keys/picker.ts): app state, not a text field, so no third key owner appears. */
  picker = $state<Picker | null>(null);
  /** The focused editor's vim mode, or null when the app has the keyboard. */
  editorMode = $state<string | null>(null);
  /**
   * The editor being typed in went away (its request closed). Plain keys are held until Esc, so
   * the rest of a sentence cannot run as commands.
   */
  held = $state(false);

  /** The region keys go to: the one asked for, or the nearest non-external one on screen. */
  get region(): Region | null {
    const requested = this.#regions.get(this.#requested);
    if (requested && !requested.onActivate) return this.#requested;
    return (
      FALLBACK.find((region) => {
        const spec = this.#regions.get(region);
        return spec !== undefined && !spec.onActivate;
      }) ?? null
    );
  }

  get regions(): Region[] {
    return ORDER.filter((region) => this.#regions.has(region));
  }

  attach(root: HTMLElement) {
    this.#root = root;
  }

  /** Register focus restoration for an active embedded surface (e.g. Canvas or Outliner). */
  registerSurfaceFocus(focus: () => boolean): () => void {
    untrack(() => (this.#surfaceFocus = focus));
    return () =>
      untrack(() => {
        if (this.#surfaceFocus === focus) this.#surfaceFocus = null;
      });
  }

  // Registration runs inside components' effects; untracked, so it never makes them re-run.

  /** A region starts with a fresh cursor each time it mounts: a new thread, a new request. */
  register(region: Region, spec: RegionSpec): () => void {
    untrack(() => {
      this.#cursors[region] = spec.follow ? Cursor.END : Cursor.START;
      this.#seen.delete(region);
      this.#regions.set(region, spec);
    });
    return () =>
      untrack(() => {
        if (this.#regions.get(region) !== spec) return;
        this.#regions.delete(region);
        if (spec.transient && this.#requested === region) this.#requested = this.region ?? region;
      });
  }

  registerGlobal(action: GlobalAction, handler: GlobalHandler): () => void {
    untrack(() => this.#globals.set(action, handler));
    return () =>
      untrack(() => {
        if (this.#globals.get(action) === handler) this.#globals.delete(action);
      });
  }

  hasGlobal(action: GlobalAction): boolean {
    return this.#globals.has(action);
  }

  registerComposer(handle: EditorHandle): () => void {
    untrack(() => (this.#composer = handle));
    return () =>
      untrack(() => {
        if (this.#composer === handle) this.#composer = null;
      });
  }

  /** The entry under a region's cursor. Reactive. */
  cursor(region: Region): string | null {
    const spec = this.#regions.get(region);
    if (!spec) return null;
    const ids = spec.ids();
    const cursor = this.#current(region);
    const id = Cursor.resolve(cursor, ids);
    if (id !== null && id === cursor.id) this.#seen.set(region, ids.indexOf(id));
    return id;
  }

  /** The stored cursor, with its entry's index as last seen rather than as last moved. */
  #current(region: Region): Cursor.Cursor {
    const cursor = this.#cursors[region];
    const seen = this.#seen.get(region);
    return seen === undefined ? cursor : { ...cursor, index: seen };
  }

  /**
   * Gives the cursor a real entry when it has none (never moved, or its entry went away), so it
   * holds that entry from now on. Returns whether it had to.
   */
  #pin(region: Region): boolean {
    const spec = this.#regions.get(region);
    if (!spec) return false;
    const ids = spec.ids();
    const cursor = this.#cursors[region];
    if (cursor.atEnd || (cursor.id !== null && ids.includes(cursor.id))) return false;
    const id = Cursor.resolve(this.#current(region), ids);
    if (id === null) return false;
    this.#cursors[region] = Cursor.at(ids, id, spec.follow);
    return true;
  }

  /** Whether the region is the one keys go to. Reactive. */
  isActive(region: Region): boolean {
    return this.editorMode === null && this.region === region;
  }

  focus(region: Region) {
    const spec = this.#regions.get(region);
    if (spec?.onActivate) {
      spec.onActivate();
      return;
    }
    this.#requested = region;
    this.#pin(region);
  }

  /** Puts a region's cursor on an entry without moving the keyboard there. */
  place(region: Region, id: string) {
    const spec = this.#regions.get(region);
    if (spec) this.#cursors[region] = Cursor.at(spec.ids(), id, spec.follow);
  }

  /** Puts a region's cursor on an entry and the keyboard in the region, as a click does. */
  point(region: Region, id: string) {
    if (!this.#regions.has(region)) return;
    this.#requested = region;
    this.place(region, id);
  }

  /** Hands the keyboard back to the active view: an active embedded surface, or the app root. */
  leaveEditor() {
    if (this.#surfaceFocus?.()) return;
    this.#root?.focus({ preventScroll: true });
  }

  /** Explicitly moves focus to the app root (e.g. clicking the sidebar while Canvas is open). */
  focusRoot() {
    this.#root?.focus({ preventScroll: true });
  }

  /**
   * Moves DOM focus to the app root unless focus already sits inside `container` (e.g. an editor
   * just clicked inside the destination view) or a blocking modal is open. Clears stale `held`.
   */
  focusRootIfOutside(container?: Node | null) {
    if (typeof document === "undefined" || hasBlockingModal()) return;
    this.held = false;
    const active = document.activeElement;
    if (active === this.#root) return;
    if (container && active && container.contains(active)) return;
    this.#root?.focus({ preventScroll: true });
  }

  /** An editor was removed while it had the keyboard. */
  editorLost() {
    this.held = true;
    this.message = copy("agents.nav.editor_closed");
  }

  openPicker(spec: PickerSpec) {
    this.closePicker();
    const index = spec.items.findIndex((item) => item.value === spec.current);
    this.picker = { ...spec, query: spec.query ?? "", index: index < 0 ? null : index };
  }

  /** Closes the picker as Esc does, telling its owner. */
  closePicker() {
    const picker = this.picker;
    this.picker = null;
    picker?.onCancel?.();
  }

  /** The picker's rows for its query, best first. Reactive. */
  pickerMatches(): FuzzyMatch<PickerItem>[] {
    const picker = this.picker;
    if (!picker) return [];
    if (picker.source) return picker.source.rows(picker.query);
    return fuzzyFilter(picker.items, picker.query, (item) => plain(item.label));
  }

  /** The highlighted row, kept inside the rows as they change. Reactive. */
  pickerIndex(): number {
    const picker = this.picker;
    if (!picker) return 0;
    const matches = this.pickerMatches();
    const wanted = picker.index ?? picker.source?.autoIndex?.(picker.query, matches) ?? 0;
    return Math.max(0, Math.min(matches.length - 1, wanted));
  }

  /** One key while the picker is open. */
  pickerKey(name: string, repeat: boolean) {
    const picker = this.picker;
    if (!picker) return;
    const outcome = pickerStep({ picker, matches: this.pickerMatches(), current: this.pickerIndex() }, name, repeat);
    if (outcome.type === "close") this.closePicker();
    else if (outcome.type === "update") this.picker = outcome.picker;
    else if (outcome.type === "pick") {
      this.picker = null;
      picker.onPick(outcome.value, picker.query);
    }
  }

  /** Points the picker at a match, as hovering does. */
  pickerHover(index: number) {
    if (this.picker && this.picker.index !== index) this.picker = { ...this.picker, index };
  }

  ask(message: Text, run: () => void) {
    this.confirm = { message, run };
  }

  /** Keys this class answers itself, without a region or a registered handler. */
  readonly #builtins: Partial<Record<Action, (count: number) => void>> = {
    regionNext: (count) => this.#cycle(count),
    regionPrevious: (count) => this.#cycle(-count),
    goRequests: () => {
      if (this.#regions.has("requests")) this.focus("requests");
      else this.message = copy("agents.nav.no_requests");
    },
    insert: () => {
      if (this.#composer) this.#composer.enter();
      else this.message = copy("agents.nav.no_composer");
    },
    help: () => (this.help = !this.help),
  };

  run(action: Action, count: number) {
    const region = this.region;
    const builtin = this.#builtins[action];
    if (isListAction(action)) {
      if (region) this.#move(region, action, count);
    } else if (builtin) builtin(count);
    else if (isRegistered(action)) this.#global(action, count);
    else if (region) this.#regionAction(region, action, count);
  }

  #global(action: (typeof REGISTERED)[number], count: number) {
    const handler = this.#globals.get(action);
    if (handler) handler(count);
    else if (action !== "exit" && action !== "goOutliner" && action !== "goCanvas") {
      this.message = copy(action === "stop" ? "agents.nav.nothing_running" : "agents.nav.no_threads");
    }
  }

  #regionAction(region: Region, action: Action, count: number) {
    const spec = this.#regions.get(region);
    const handler = spec?.actions?.[action as RegionAction];
    if (!spec || !handler) return;
    // In a region that changes on its own, act only on the entry the reader chose: if it went
    // away, this key moves to what is there now and the next one acts on it.
    if (this.#pin(region) && spec.transient) {
      this.message = copy("agents.nav.entry_gone");
      return;
    }
    handler(this.cursor(region), count);
  }

  #move(region: Region, action: ListAction, count: number) {
    const spec = this.#regions.get(region);
    if (!spec) return;
    const ids = spec.ids();
    const current = this.#current(region);
    const next = {
      down: () => Cursor.move(current, ids, count, spec.follow),
      up: () => Cursor.move(current, ids, -count, spec.follow),
      top: () => Cursor.first(ids),
      bottom: () => Cursor.last(ids, spec.follow),
    }[action]();
    this.#cursors[region] = next;
    const id = Cursor.resolve(next, ids);
    if (id !== null) spec.reveal?.(id);
  }

  #cycle(delta: number) {
    const regions = this.regions;
    const region = this.region;
    if (regions.length === 0 || region === null) return;
    const index = regions.indexOf(region);
    const next = regions[(((index + delta) % regions.length) + regions.length) % regions.length];
    if (next) this.focus(next);
  }
}

export const nav = new Nav();

const LIST_ACTIONS: readonly string[] = ["down", "up", "top", "bottom"] satisfies ListAction[];
const isListAction = (action: Action): action is ListAction => LIST_ACTIONS.includes(action);

/** Global actions a component answers while it's on screen (registerGlobal). */
const REGISTERED = [
  "threadNext",
  "threadPrevious",
  "newThread",
  "goIssues",
  "goOutliner",
  "goCanvas",
  "goVerify",
  "stop",
  "exit",
] as const satisfies GlobalAction[];
const isRegistered = (action: Action): action is (typeof REGISTERED)[number] =>
  (REGISTERED as readonly string[]).includes(action);
