// Shared Arc-style browser keyboard shortcut matcher used by both main (`before-input-event`) and
// renderer (`keydown`), deliberately leaving Cmd+K and Cmd+B free for guest web apps.
import type { BrowserHostCommand } from "./browser-ipc.js";

export interface BrowserShortcutInput {
  readonly key: string;
  readonly code: string;
  readonly meta: boolean;
  readonly control: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly repeat: boolean;
}

export type BrowserInputAction =
  | { readonly kind: "host"; readonly command: BrowserHostCommand; readonly focusHost: boolean }
  | { readonly kind: "close-tab" }
  | { readonly kind: "toggle-pin-tab" }
  | { readonly kind: "reopen-tab" }
  | { readonly kind: "save-page" }
  | { readonly kind: "copy-url" }
  | { readonly kind: "reload"; readonly ignoreCache: boolean }
  | { readonly kind: "nav"; readonly action: "back" | "forward" }
  | { readonly kind: "nav-if-not-editable"; readonly action: "back" | "forward" }
  | { readonly kind: "stop-load" }
  | { readonly kind: "step-tab"; readonly delta: -1 | 1 }
  | { readonly kind: "jump-tab"; readonly index: number }
  | { readonly kind: "devtools" }
  | { readonly kind: "view-source" }
  | { readonly kind: "open-history" }
  | { readonly kind: "zoom"; readonly delta: "in" | "out" | "reset" }
  | { readonly kind: "print" };

const ALT_MAP: Readonly<Record<string, BrowserInputAction>> = {
  ArrowUp: { kind: "step-tab", delta: -1 },
  ArrowDown: { kind: "step-tab", delta: 1 },
  ArrowLeft: { kind: "step-tab", delta: -1 },
  ArrowRight: { kind: "step-tab", delta: 1 },
  BracketLeft: { kind: "host", command: "pane-focus-prev", focusHost: true },
  BracketRight: { kind: "host", command: "pane-focus-next", focusHost: true },
  "[": { kind: "host", command: "pane-focus-prev", focusHost: true },
  "]": { kind: "host", command: "pane-focus-next", focusHost: true },
  i: { kind: "devtools" },
  j: { kind: "devtools" },
  u: { kind: "view-source" },
  l: { kind: "host", command: "open-downloads", focusHost: false },
};

const SHIFT_MAP: Readonly<Record<string, BrowserInputAction>> = {
  t: { kind: "reopen-tab" },
  s: { kind: "save-page" },
  c: { kind: "copy-url" },
  r: { kind: "reload", ignoreCache: true },
  p: { kind: "host", command: "toggle-pin", focusHost: false },
  g: { kind: "host", command: "find-prev", focusHost: false },
  w: { kind: "host", command: "pane-close", focusHost: true },
  Enter: { kind: "host", command: "pane-toggle-zoom", focusHost: false },
  Backslash: { kind: "host", command: "pane-split-down", focusHost: true },
  "|": { kind: "host", command: "pane-split-down", focusHost: true },
  BracketLeft: { kind: "step-tab", delta: -1 },
  BracketRight: { kind: "step-tab", delta: 1 },
  "{": { kind: "step-tab", delta: -1 },
  "}": { kind: "step-tab", delta: 1 },
  Equal: { kind: "zoom", delta: "in" },
  "+": { kind: "zoom", delta: "in" },
};

const PLAIN_MAP: Readonly<Record<string, BrowserInputAction>> = {
  t: { kind: "host", command: "open-command-bar", focusHost: true },
  s: { kind: "host", command: "toggle-sidebar", focusHost: false },
  l: { kind: "host", command: "focus-address", focusHost: true },
  d: { kind: "toggle-pin-tab" },
  w: { kind: "close-tab" },
  r: { kind: "reload", ignoreCache: false },
  "\\": { kind: "host", command: "pane-split-right", focusHost: true },
  "[": { kind: "nav", action: "back" },
  "]": { kind: "nav", action: "forward" },
  y: { kind: "open-history" },
  f: { kind: "host", command: "toggle-find", focusHost: true },
  g: { kind: "host", command: "find-next", focusHost: false },
  e: { kind: "host", command: "find-use-selection", focusHost: false },
  j: { kind: "host", command: "open-downloads", focusHost: false },
  p: { kind: "print" },
  "=": { kind: "zoom", delta: "in" },
  "+": { kind: "zoom", delta: "in" },
  "-": { kind: "zoom", delta: "out" },
  "0": { kind: "zoom", delta: "reset" },
};

const ZOOM_KEYS = new Set(["=", "+", "-"]);

function codeLetter(code: string): string {
  return code.startsWith("Key") && code.length === 4 ? code.slice(3).toLowerCase() : code;
}

function matchPlainChord(key: string, repeat: boolean): BrowserInputAction | null {
  if (repeat && !ZOOM_KEYS.has(key)) return null;
  if (key >= "1" && key <= "9") return { kind: "jump-tab", index: Number(key) - 1 };
  return PLAIN_MAP[key] ?? null;
}

function matchPrimaryChord(input: BrowserShortcutInput): BrowserInputAction | null {
  const key = input.key.toLowerCase();
  const code = codeLetter(input.code);
  if (input.alt) return input.shift ? null : (ALT_MAP[code] ?? ALT_MAP[input.key] ?? ALT_MAP[key] ?? null);
  if (input.shift) return SHIFT_MAP[code] ?? SHIFT_MAP[key] ?? null;
  return matchPlainChord(key, input.repeat);
}

function modMask(input: BrowserShortcutInput): number {
  return (input.meta ? 1 : 0) | (input.control ? 2 : 0) | (input.alt ? 4 : 0) | (input.shift ? 8 : 0);
}

function matchBackForwardArrow(input: BrowserShortcutInput, isMac: boolean): BrowserInputAction | null {
  if (input.repeat || modMask(input) !== (isMac ? 1 : 4)) return null;
  if (input.key === "ArrowLeft") return { kind: "nav-if-not-editable", action: "back" };
  if (input.key === "ArrowRight") return { kind: "nav-if-not-editable", action: "forward" };
  return null;
}

const CTRL_ALT_FOCUS: Readonly<Record<string, BrowserHostCommand>> = {
  h: "pane-focus-left",
  j: "pane-focus-down",
  k: "pane-focus-up",
  l: "pane-focus-right",
  ArrowLeft: "pane-focus-left",
  ArrowDown: "pane-focus-down",
  ArrowUp: "pane-focus-up",
  ArrowRight: "pane-focus-right",
};

function matchCtrlAltFocus(input: BrowserShortcutInput): BrowserInputAction | null {
  if (input.repeat) return null;
  const cmd = CTRL_ALT_FOCUS[codeLetter(input.code)] ?? CTRL_ALT_FOCUS[input.key];
  return cmd ? { kind: "host", command: cmd, focusHost: true } : null;
}

function matchSpecialChord(input: BrowserShortcutInput): BrowserInputAction | null {
  const mods = modMask(input);
  if (mods === 0 && input.key === "Escape" && !input.repeat) return { kind: "stop-load" };
  if ((mods === 2 || mods === 10) && input.key === "Tab") {
    return { kind: "host", command: mods === 10 ? "mru-prev" : "mru-next", focusHost: true };
  }
  return mods === 6 ? matchCtrlAltFocus(input) : null;
}

export function matchBrowserShortcut(input: BrowserShortcutInput, isMac: boolean): BrowserInputAction | null {
  const special = matchSpecialChord(input) ?? matchBackForwardArrow(input, isMac);
  if (special) return special;
  const primary = isMac ? input.meta && !input.control : input.control && !input.meta;
  return primary ? matchPrimaryChord(input) : null;
}
