/**
 * The one keydown listener. A key belongs to the editor or foreign control it was typed in; inside
 * an embedded surface (e.g. Canvas) the surface owns its own keys while cross-surface shell chords
 * (`gi`, `gv`, `gn`, `go`, `gc`, `?`) still route to the host; otherwise the app takes every plain
 * key and lets Ctrl/scroll keys go to the browser unless the region binds them.
 */
import { copy } from "../lib/copy";
import { bindingsFor, shellBindingsFor, type Action, type Binding } from "./keymap";
import { nav } from "./nav.svelte";
import { keyName } from "./notation";
import { claims, EMPTY, step, type Pending } from "./sequence";

export type KeyOwner = "app" | "shell" | "foreign";

/** Minimal element shape needed for target classification (testable without DOM globals). */
export interface TargetLike {
  closest(selector: string): { getAttribute(name: string): string | null } | null;
}

export interface ShellKeyResult {
  /** True when the shell consumed the key and the embedded surface must not see it. */
  readonly consumed: boolean;
  readonly pending: Pending;
  readonly action?: Action;
  readonly repeat?: boolean;
}

const EDITOR_SELECTOR = ".cm-editor";
const EMBEDDED_SURFACE_SELECTOR = "[data-embedded-surface]";
/** Targets where keys belong exclusively to a control, editor, dialog, overlay, or interactive widget. */
const FOREIGN_TARGET_SELECTOR = `${EDITOR_SELECTOR}, [data-dev-overlay]:not([data-dev-pill]), [data-form-dialog], [data-modal-dialog], dialog[open], [data-widget-id], [role="application"], input, textarea, select, [contenteditable="true"]`;
const BLOCKING_MODAL_SELECTOR = "[data-dev-shield], [data-modal-dialog], dialog[open]";

const PICKER_CTRL_KEYS = new Set(["<C-n>", "<C-p>", "<C-j>", "<C-k>", "<C-u>", "<C-c>"]);

/** Named keys the browser can keep when the app does not bind them: they only scroll. */
const SCROLL_KEYS = /^<(?:S-)?(?:Up|Down|Left|Right|PageUp|PageDown|Home|End)>$/;

/** Classify who owns a keyboard target: full app, embedded surface sharing shell chords, or foreign input/exclusive surface. */
export function classifyTarget(target: TargetLike | null): KeyOwner {
  if (target === null) return "app";
  if (target.closest(FOREIGN_TARGET_SELECTOR) !== null) return "foreign";
  const surface = target.closest(EMBEDDED_SURFACE_SELECTOR);
  if (surface === null) return "app";
  return surface.getAttribute("data-embedded-surface") === "exclusive" ? "foreign" : "shell";
}

/**
 * Resolve one key while focus is inside an embedded surface (e.g. Canvas) that delegates shell
 * navigation chords. Unmatched starting keys pass straight through untouched; counts are disabled
 * so surface digit shortcuts (e.g. pen presets `1`/`2`/`3`) never collide.
 */
export function resolveShellKey(bindings: readonly Binding[], pending: Pending, name: string): ShellKeyResult {
  if (pending.keys.length > 0 && name === "<Esc>") return { consumed: true, pending: EMPTY };
  const result = step(bindings, pending, name, false);
  if (result.kind === "pending") return { consumed: true, pending: result.pending };
  if (result.kind === "run") {
    return { consumed: true, pending: EMPTY, action: result.action, repeat: Boolean(result.binding.repeat) };
  }
  return { consumed: pending.keys.length > 0, pending: EMPTY };
}

function textSelected(): boolean {
  const selection = window.getSelection();
  return selection !== null && !selection.isCollapsed && selection.toString().length > 0;
}

const canHandleEvent = (event: KeyboardEvent) =>
  event.isTrusted && !event.defaultPrevented && document.querySelector(BLOCKING_MODAL_SELECTOR) === null;

/** Ctrl+C copies a selection; it stops a run only when there is nothing to copy. */
const copies = (name: string) => name === "<C-c>" && textSelected();

function take(event: KeyboardEvent) {
  event.preventDefault();
  event.stopPropagation();
}

const hasPending = () => nav.pending.count !== "" || nav.pending.keys.length > 0;
const isIdleEscape = (name: string) => name === "<Esc>" && !nav.confirm && !nav.help && !nav.held && !hasPending();

function handleKey(event: KeyboardEvent) {
  if (!canHandleEvent(event)) return;
  const name = keyName(event);
  if (name === null) return;
  if (nav.picker) {
    pickerKey(event, name);
    return;
  }
  if (nav.help) {
    if (name.startsWith("<C-") || SCROLL_KEYS.test(name)) return;
    take(event);
    promptTakes(name, event.repeat);
    return;
  }
  const owner = classifyTarget(event.target instanceof Element ? event.target : null);
  if (owner === "foreign") return;
  if (owner === "shell") {
    handleShellKey(event, name);
    return;
  }
  handleAppKey(event, name);
}

function handleShellKey(event: KeyboardEvent, name: string) {
  const bindings = shellBindingsFor(nav.hasGlobal("exit"), nav.hasGlobal("goOutliner"), nav.hasGlobal("goCanvas"));
  const outcome = resolveShellKey(bindings, nav.pending, name);
  if (!outcome.consumed) return;
  take(event);
  nav.pending = outcome.pending;
  if (outcome.action && (!event.repeat || outcome.repeat)) nav.run(outcome.action, 1);
}

function handleAppKey(event: KeyboardEvent, name: string) {
  const bindings = bindingsFor(
    nav.region,
    nav.hasGlobal("exit"),
    nav.hasGlobal("goOutliner"),
    nav.hasGlobal("goCanvas"),
  );
  if (browserKeeps(name, bindings) || copies(name)) return;
  // When nothing in vim nav needs cancelling, let view-level Escape handlers (drawer, compact detail) run.
  if (isIdleEscape(name)) {
    nav.message = null;
    return;
  }
  take(event);
  if (!promptTakes(name, event.repeat)) sequence(name, bindings, event.repeat);
}

/** The picker takes every key but the browser's own Ctrl shortcuts. */
function pickerKey(event: KeyboardEvent, name: string) {
  if (name.startsWith("<C-") && !PICKER_CTRL_KEYS.has(name)) return;
  take(event);
  nav.pickerKey(name, event.repeat);
}

/** Ctrl and scroll keys stay the browser's unless the region binds them (and no prompt is up). */
function browserKeeps(name: string, bindings: readonly Binding[]): boolean {
  if (!name.startsWith("<C-") && !SCROLL_KEYS.test(name)) return false;
  const prompting = nav.confirm !== null || nav.help || nav.held;
  // A bound Ctrl key after a prefix that leads nowhere starts fresh, as it would alone.
  const fresh = !claims(bindings, nav.pending, name);
  if (prompting || (fresh && !claims(bindings, EMPTY, name))) {
    if (!prompting) nav.pending = EMPTY;
    return true;
  }
  if (fresh) nav.pending = EMPTY;
  return false;
}

/** A yes/no question, the help, or held keys take the key before any binding. */
function promptTakes(name: string, repeat: boolean): boolean {
  if (nav.confirm) {
    const { run } = nav.confirm;
    nav.confirm = null;
    if (name === "y" && !repeat) run();
    else nav.message = copy("agents.nav.cancelled");
  } else if (nav.help) {
    if (name === "<Esc>" || name === "?" || name === "q") nav.help = false;
  } else if (nav.held) {
    if (name === "<Esc>") {
      nav.held = false;
      nav.message = null;
    }
  } else return false;
  return true;
}

/** The key as part of a sequence (`gg`, `3j`): wait for more, run it, or drop it. */
function sequence(name: string, bindings: readonly Binding[], repeat: boolean) {
  nav.message = null;
  if (name === "<Esc>") {
    nav.pending = EMPTY;
    return;
  }
  const result = step(bindings, nav.pending, name);
  if (result.kind === "pending") {
    nav.pending = result.pending;
    return;
  }
  nav.pending = EMPTY;
  if (result.kind === "none" || (repeat && !result.binding.repeat)) return;
  nav.run(result.action, result.count);
}

export function startKeyboard(root: HTMLElement): () => void {
  nav.attach(root);
  const clearPending = () => {
    if (hasPending()) nav.pending = EMPTY;
  };
  // Outside editors and embedded surfaces only the root holds focus: a clicked button or link keeps
  // none, so no key (with or without modifiers) can press it later. Clicks still land; selection stays.
  const onFocusIn = (event: FocusEvent) => {
    const target = event.target;
    if (target === root || !(target instanceof Element)) return;
    if (target.closest(EDITOR_SELECTOR)) nav.held = false;
    const owner = classifyTarget(target);
    if (owner === "foreign") clearPending();
    else if (owner === "app") root.focus({ preventScroll: true });
  };
  window.addEventListener("keydown", handleKey, true);
  window.addEventListener("focusin", onFocusIn, true);
  window.addEventListener("pointerdown", clearPending, true);
  window.addEventListener("blur", clearPending);
  return () => {
    window.removeEventListener("keydown", handleKey, true);
    window.removeEventListener("focusin", onFocusIn, true);
    window.removeEventListener("pointerdown", clearPending, true);
    window.removeEventListener("blur", clearPending);
  };
}
