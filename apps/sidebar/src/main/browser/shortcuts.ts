// Arc-style keyboard shortcut matcher for main-process `WebContents.on("before-input-event")`.
// Runs before guest web pages see keys so browser/shell chords work while focus is inside a page,
// while deliberately leaving Cmd+K and Cmd+B free for web apps (Slack, Linear, Notion, Google Docs).
import type { BrowserHostCommand } from "../../shared/browser-ipc.js";

export interface BrowserInputKey {
  readonly type: string;
  readonly key: string;
  readonly code: string;
  readonly meta: boolean;
  readonly control: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly isAutoRepeat: boolean;
}

export type BrowserInputAction =
  | { readonly kind: "host"; readonly command: BrowserHostCommand; readonly focusHost: boolean }
  | { readonly kind: "close-tab" }
  | { readonly kind: "reopen-tab" }
  | { readonly kind: "save-page" }
  | { readonly kind: "copy-url" }
  | { readonly kind: "reload"; readonly ignoreCache: boolean }
  | { readonly kind: "nav"; readonly action: "back" | "forward" }
  | { readonly kind: "step-tab"; readonly delta: -1 | 1 }
  | { readonly kind: "jump-tab"; readonly index: number }
  | { readonly kind: "devtools" }
  | { readonly kind: "zoom"; readonly delta: "in" | "out" | "reset" }
  | { readonly kind: "print" };

const ALT_MAP: Readonly<Record<string, BrowserInputAction>> = {
  ArrowUp: { kind: "step-tab", delta: -1 },
  ArrowDown: { kind: "step-tab", delta: 1 },
  KeyI: { kind: "devtools" },
  i: { kind: "devtools" },
  KeyL: { kind: "host", command: "open-downloads", focusHost: false },
  l: { kind: "host", command: "open-downloads", focusHost: false },
};

const SHIFT_MAP: Readonly<Record<string, BrowserInputAction>> = {
  KeyT: { kind: "reopen-tab" },
  t: { kind: "reopen-tab" },
  KeyS: { kind: "save-page" },
  s: { kind: "save-page" },
  KeyC: { kind: "copy-url" },
  c: { kind: "copy-url" },
  KeyR: { kind: "reload", ignoreCache: true },
  r: { kind: "reload", ignoreCache: true },
  KeyP: { kind: "host", command: "toggle-pin", focusHost: false },
  p: { kind: "host", command: "toggle-pin", focusHost: false },
  KeyG: { kind: "host", command: "find-prev", focusHost: false },
  g: { kind: "host", command: "find-prev", focusHost: false },
  Equal: { kind: "zoom", delta: "in" },
  "+": { kind: "zoom", delta: "in" },
};

const PLAIN_MAP: Readonly<Record<string, BrowserInputAction>> = {
  t: { kind: "host", command: "open-command-bar", focusHost: true },
  s: { kind: "host", command: "toggle-sidebar", focusHost: false },
  l: { kind: "host", command: "focus-address", focusHost: true },
  w: { kind: "close-tab" },
  r: { kind: "reload", ignoreCache: false },
  "[": { kind: "nav", action: "back" },
  "]": { kind: "nav", action: "forward" },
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

function isPrimaryMod(input: BrowserInputKey, platform: NodeJS.Platform): boolean {
  return platform === "darwin" ? input.meta && !input.control : input.control && !input.meta;
}

function matchPlainChord(key: string, repeat: boolean): BrowserInputAction | null {
  if (repeat && !ZOOM_KEYS.has(key)) return null;
  if (key >= "1" && key <= "9") return { kind: "jump-tab", index: Number(key) - 1 };
  return PLAIN_MAP[key] ?? null;
}

function matchPrimaryChord(input: BrowserInputKey): BrowserInputAction | null {
  const key = input.key.toLowerCase();
  if (input.alt) return input.shift ? null : (ALT_MAP[input.code] ?? ALT_MAP[input.key] ?? ALT_MAP[key] ?? null);
  if (input.shift) return SHIFT_MAP[input.code] ?? SHIFT_MAP[key] ?? null;
  return matchPlainChord(key, input.isAutoRepeat);
}

export function matchBrowserInput(
  input: BrowserInputKey,
  platform: NodeJS.Platform = process.platform,
): BrowserInputAction | null {
  if (input.type !== "keyDown") return null;
  if (input.control && !input.meta && !input.alt && input.key === "Tab") {
    return { kind: "host", command: input.shift ? "mru-prev" : "mru-next", focusHost: true };
  }
  if (!isPrimaryMod(input, platform)) return null;
  return matchPrimaryChord(input);
}
