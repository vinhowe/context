export type ToolMode =
  | "select"
  | "hand"
  | "text"
  | "card"
  | "ink"
  | "highlighter"
  | "eraser"
  | "lasso"
  | "section"
  | "connector"
  | "comment";

export interface RawKeyEvent {
  key: string;
  code: string;
  mods: number;
  nowMs: number;
}

export interface PointerDownArgs {
  x: number;
  y: number;
  ts: number;
  pressure: number;
  mods: number;
  forcePan: boolean;
}

export interface SafariGestureEvent extends UIEvent {
  scale: number;
  clientX: number;
  clientY: number;
}

export const MOD_PRIMARY = 1;
export const MOD_SHIFT = 2;
export const MOD_ALT = 4;
export const MOD_STYLUS = 8;

export interface ModifierFlagsLike {
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  pointerType?: string;
}

/** Detect Apple platforms (macOS, iPadOS, iOS) where ⌘ is primary and Ctrl+click opens the context menu. */
export function isApplePlatform(userAgent: string): boolean {
  return /Mac|iPhone|iPad|iPod/i.test(userAgent);
}

/** Encode keyboard modifier flags into Rust's canonical `u8` bitmask (`1 = Mod, 2 = Shift, 4 = Alt`). */
export function encodeKeyMods(e: ModifierFlagsLike): number {
  return (e.metaKey || e.ctrlKey ? MOD_PRIMARY : 0) | (e.shiftKey ? MOD_SHIFT : 0) | (e.altKey ? MOD_ALT : 0);
}

/**
 * Encode pointer modifier flags into Rust's canonical `u8` bitmask
 * (`1 = deep-select, 2 = shift, 4 = alt, 8 = hardware stylus`).
 *
 * On Apple platforms only `metaKey` (⌘) triggers deep-select so `Ctrl+click` stays reserved for the
 * native context menu. On non-Apple platforms `ctrlKey` (or `metaKey`) triggers deep-select.
 */
export function encodePointerMods(e: ModifierFlagsLike, isApple: boolean): number {
  const primary = isApple ? e.metaKey : e.ctrlKey || e.metaKey;
  const stylus = e.pointerType === "pen" ? MOD_STYLUS : 0;
  return (primary ? MOD_PRIMARY : 0) | (e.shiftKey ? MOD_SHIFT : 0) | (e.altKey ? MOD_ALT : 0) | stylus;
}

/** True when a primary mouse press on macOS/iPadOS is a `Ctrl+click` context-menu gesture. */
export function isAppleControlClick(e: ModifierFlagsLike & { button: number }, isApple: boolean): boolean {
  return isApple && e.button === 0 && e.ctrlKey && !e.metaKey;
}

/** True when a key press/release toggles the platform deep-select modifier (`Meta` on Apple, `Control` elsewhere). */
export function isDeepSelectModifierKey(key: string, isApple: boolean): boolean {
  return isApple ? key === "Meta" : key === "Control" || key === "Meta";
}

/** True when a DOM event target is an active text-entry control that should keep bare keys. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.isContentEditable ||
    target.closest("[contenteditable='true'], [contenteditable='']") !== null
  );
}

function isGlobalCanvasShortcut(e: KeyboardEvent, mods: number): boolean {
  if ((mods & MOD_PRIMARY) === 0) return false;
  if (e.key.toLowerCase() === "k" || e.key === "/") return true;
  return !e.shiftKey && !e.altKey && (e.key === "\\" || e.code === "Backslash");
}

/** True when a keyboard event should bypass canvas shortcuts (typing targets or held non-repeatable keys). */
export function shouldIgnoreKeyDown(e: KeyboardEvent, mods: number): boolean {
  if (isTypingTarget(e.target) && !isGlobalCanvasShortcut(e, mods)) return true;
  return e.repeat && (mods & MOD_PRIMARY) === 0 && e.code !== "BracketLeft" && e.code !== "BracketRight";
}

/** Normalize browser wheel deltas across pixel, line, and page delta modes. */
export function normalizeWheelDelta(e: WheelEvent): { dx: number; dy: number } {
  const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
  return { dx: e.deltaX * scale, dy: e.deltaY * scale };
}

/** Distinguish discrete mouse-wheel ticks from smooth trackpad pinch/scroll events. */
export function isDiscreteMouseWheel(e: WheelEvent, dy: number): boolean {
  return e.deltaMode !== 0 || (Math.abs(dy) >= 48 && Number.isInteger(dy));
}

/** Pack coalesced pointer move samples `[x, y, ts, pressure, ...]` into a reusable scratch buffer. */
export function packPointerMoveSamples(
  e: PointerEvent,
  rect: { left: number; top: number },
  scratch: Float64Array<ArrayBuffer>,
): { scratch: Float64Array<ArrayBuffer>; packed: Float64Array<ArrayBuffer> } {
  const events = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
  const list = events.length > 0 ? events : [e];
  const needed = list.length * 4;
  const buf = scratch.length < needed ? new Float64Array(needed * 2) : scratch;
  for (let i = 0; i < list.length; i++) {
    const ev = list[i];
    if (!ev) continue;
    const base = i * 4;
    buf[base] = ev.clientX - rect.left;
    buf[base + 1] = ev.clientY - rect.top;
    buf[base + 2] = ev.timeStamp;
    buf[base + 3] = ev.pressure;
  }
  return { scratch: buf, packed: buf.subarray(0, needed) };
}
