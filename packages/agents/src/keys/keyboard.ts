/**
 * The one keydown listener. A key belongs to the editor it was typed in, and otherwise to the app.
 * The app takes every plain key; Ctrl and scroll keys go to the browser unless the region binds
 * them.
 */
import { copy } from "../lib/copy";
import { bindingsFor, type Binding } from "./keymap";
import { nav } from "./nav.svelte";
import { keyName } from "./notation";
import { claims, EMPTY, step } from "./sequence";

const EDITOR_SELECTOR = ".cm-editor";
/** Where keys and focus belong to something else: an editor, embedded surface (outliner/canvas), modal form, inputs, or an open dev-review drawer/popover. */
const ELSEWHERE = `${EDITOR_SELECTOR}, [data-embedded-surface], [data-dev-overlay]:not([data-dev-pill]), [data-form-dialog], [data-modal-dialog], input, textarea, select, [contenteditable="true"]`;

const PICKER_CTRL_KEYS = new Set(["<C-n>", "<C-p>", "<C-j>", "<C-k>", "<C-u>", "<C-c>"]);

/** Named keys the browser can keep when the app does not bind them: they only scroll. */
const SCROLL_KEYS = /^<(?:S-)?(?:Up|Down|Left|Right|PageUp|PageDown|Home|End)>$/;

const owned = (target: EventTarget | null) => target instanceof Element && target.closest(ELSEWHERE) !== null;

function textSelected(): boolean {
  const selection = window.getSelection();
  return selection !== null && !selection.isCollapsed && selection.toString().length > 0;
}

/** A real key nobody has handled yet, outside editors, modals, and active dev-review shields. */
const fresh = (event: KeyboardEvent) =>
  event.isTrusted &&
  !event.defaultPrevented &&
  !owned(event.target) &&
  document.querySelector("[data-dev-shield], [data-modal-dialog]") === null;

/** Ctrl+C copies a selection; it stops a run only when there is nothing to copy. */
const copies = (name: string) => name === "<C-c>" && textSelected();

function take(event: KeyboardEvent) {
  event.preventDefault();
  event.stopPropagation();
}

const hasPending = () => nav.pending.count !== "" || nav.pending.keys.length > 0;
const isIdleEscape = (name: string) => name === "<Esc>" && !nav.confirm && !nav.help && !nav.held && !hasPending();

function handleKey(event: KeyboardEvent) {
  if (!fresh(event)) return;
  const name = keyName(event);
  if (name === null) return;
  if (nav.picker) {
    pickerKey(event, name);
    return;
  }
  const bindings =
    nav.region === null
      ? []
      : bindingsFor(nav.region, nav.hasGlobal("exit"), nav.hasGlobal("goOutliner"), nav.hasGlobal("goCanvas"));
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
  // Outside editors only the root holds focus: a clicked button or link keeps none, so no key
  // (with or without modifiers) can press it later. Clicks still land; text selection stays.
  const onFocusIn = (event: FocusEvent) => {
    const target = event.target;
    if (target === root || !(target instanceof Element)) return;
    if (target.closest(EDITOR_SELECTOR)) nav.held = false;
    else if (!owned(target)) root.focus({ preventScroll: true });
  };
  window.addEventListener("keydown", handleKey, true);
  window.addEventListener("focusin", onFocusIn, true);
  return () => {
    window.removeEventListener("keydown", handleKey, true);
    window.removeEventListener("focusin", onFocusIn, true);
  };
}
