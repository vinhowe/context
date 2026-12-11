// Keyboard, IME, paste, wheel, mouse-tracking, text-selection, and Cmd+Click URL handling
// for GhosttySurface. Keeps workspace/multiplexer Cmd-chords free while giving the PTY full
// access to Ctrl-chords, Esc, arrows, and Kitty/xterm key & mouse protocols.
import type { GhosttyTerminalCore } from "$ghostty/core";
import type { GhosttyCellMetrics } from "$ghostty/renderer";

export interface GhosttyInputHost {
  readonly container: HTMLElement;
  readonly textarea: HTMLTextAreaElement;
  readonly padding: number;
  readonly getCore: () => GhosttyTerminalCore | null;
  readonly getMetrics: () => GhosttyCellMetrics;
  readonly getGrid: () => { readonly cols: number; readonly rows: number };
  readonly focus: () => void;
  readonly requestRender: (forceFull?: boolean) => void;
  readonly onData: (data: string, opts?: { readonly binary?: boolean }) => void;
  readonly onClear?: (() => void) | undefined;
  readonly onOpenUrl?: ((url: string) => void) | undefined;
  readonly onScrollChange?: (() => void) | undefined;
}

const URL_RE = /https?:\/\/[^\s<>"'`)\]}]+/g;
const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
const MULTI_CLICK_MS = 450;

const MAC_META_NAV: Readonly<Record<string, string>> = {
  ArrowLeft: "\x01",
  ArrowRight: "\x05",
  Backspace: "\x15",
};

const MAC_ALT_NAV: Readonly<Record<string, string>> = {
  ArrowLeft: "\x1bb",
  ArrowRight: "\x1bf",
  Backspace: "\x17",
};

function primaryMod(e: KeyboardEvent | MouseEvent): boolean {
  return IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

function mouseMods(e: MouseEvent): number {
  return (e.shiftKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.altKey ? 4 : 0) | (e.metaKey ? 8 : 0);
}

function promptNavSequence(e: KeyboardEvent): string | null {
  if (!IS_MAC || e.ctrlKey || e.shiftKey) return null;
  if (e.metaKey && !e.altKey) return MAC_META_NAV[e.key] ?? null;
  if (e.altKey && !e.metaKey) return MAC_ALT_NAV[e.key] ?? null;
  return null;
}

function cellFromClientPoint(host: GhosttyInputHost, clientX: number, clientY: number): { x: number; y: number } {
  const rect = host.container.getBoundingClientRect();
  const metrics = host.getMetrics();
  const grid = host.getGrid();
  const col = Math.floor((clientX - rect.left - host.padding) / metrics.width);
  const row = Math.floor((clientY - rect.top - host.padding) / metrics.height);
  return {
    x: Math.max(0, Math.min(grid.cols - 1, col)),
    y: Math.max(0, Math.min(grid.rows - 1, row)),
  };
}

function findPlainUrlAt(rowText: string, col: number): string | null {
  URL_RE.lastIndex = 0;
  let match = URL_RE.exec(rowText);
  while (match !== null) {
    const start = match.index;
    const raw = match[0].replace(/[.,;:!?]+$/, "");
    if (col >= start && col < start + raw.length) return raw;
    match = URL_RE.exec(rowText);
  }
  return null;
}

function linkAtCell(core: GhosttyTerminalCore, col: number, row: number): string | null {
  const oscLink = core.hyperlinkAt(col, row);
  if (oscLink) return oscLink;
  const rowText = core.snapshot().rowData[row]?.text ?? "";
  return findPlainUrlAt(rowText, col);
}

function sendPasteText(host: GhosttyInputHost, text: string): void {
  const core = host.getCore();
  if (!core || text.length === 0) return;
  const encoded = core.encodePaste(text);
  if (encoded.length === 0) return;
  core.clearSelection();
  core.scrollToBottom();
  host.onData(encoded);
  host.requestRender();
}

function scrollDeltaForKey(key: string, page: number): number | "bottom" | null {
  if (key === "PageUp") return -page;
  if (key === "PageDown") return page;
  if (key === "Home") return -100_000;
  if (key === "End") return "bottom";
  return null;
}

function handleScrollKey(host: GhosttyInputHost, core: GhosttyTerminalCore, e: KeyboardEvent): boolean {
  const onlyShift = e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
  if (!onlyShift || core.isAlternateScreen()) return false;
  const action = scrollDeltaForKey(e.key, Math.max(1, host.getGrid().rows - 1));
  if (action === null) return false;
  if (action === "bottom") core.scrollToBottom();
  else core.scroll(action);
  e.preventDefault();
  host.requestRender(true);
  host.onScrollChange?.();
  return true;
}

function handleAppClipboardKey(host: GhosttyInputHost, core: GhosttyTerminalCore, e: KeyboardEvent): boolean {
  const lower = e.key.toLowerCase();
  if (!primaryMod(e) || e.altKey || e.shiftKey) return false;
  if (lower === "c") {
    const selected = core.selectionText();
    if (!selected) return false;
    e.preventDefault();
    void navigator.clipboard.writeText(selected).catch(() => undefined);
    return true;
  }
  if (lower === "a") {
    e.preventDefault();
    core.selectAll();
    host.requestRender(true);
    return true;
  }
  if (lower === "k" && host.onClear) {
    e.preventDefault();
    host.onClear();
    return true;
  }
  return false;
}

function shouldBubbleGlobalChord(e: KeyboardEvent): boolean {
  if (IS_MAC && e.metaKey) return true;
  return (e.altKey || e.ctrlKey) && e.key === "Tab";
}

function motionButton(buttons: number): number | null {
  if (buttons & 1) return 0;
  if (buttons & 2) return 2;
  if (buttons & 4) return 1;
  return null;
}

interface MouseEncodeRequest {
  readonly action: "press" | "release" | "motion";
  readonly event: MouseEvent;
  readonly overrideButton?: number | undefined;
}

function encodeMouseEvent(host: GhosttyInputHost, core: GhosttyTerminalCore, req: MouseEncodeRequest) {
  const { action, event: e, overrideButton } = req;
  const rect = host.container.getBoundingClientRect();
  const metrics = host.getMetrics();
  const button = overrideButton ?? (action === "motion" ? motionButton(e.buttons) : e.button);
  return core.encodeMouse({
    action,
    button,
    mods: mouseMods(e),
    x: e.clientX - rect.left,
    y: e.clientY - rect.top,
    screenWidth: rect.width,
    screenHeight: rect.height,
    cellWidth: metrics.width,
    cellHeight: metrics.height,
    paddingLeft: host.padding,
    paddingRight: host.padding,
    paddingTop: host.padding,
    paddingBottom: host.padding,
    anyButtonPressed: overrideButton !== undefined ? false : e.buttons !== 0,
  });
}

function sendMouseReport(
  host: GhosttyInputHost,
  core: GhosttyTerminalCore,
  action: "press" | "release" | "motion",
  event: MouseEvent,
): void {
  const report = encodeMouseEvent(host, core, { action, event });
  if (report.data) host.onData(report.data, report.binary ? { binary: true } : undefined);
}

function emitWheelMouseReports(
  host: GhosttyInputHost,
  core: GhosttyTerminalCore,
  rows: number,
  event: WheelEvent,
): void {
  const overrideButton = rows < 0 ? 4 : 5;
  const count = Math.abs(rows);
  for (let i = 0; i < count; i += 1) {
    const report = encodeMouseEvent(host, core, { action: "press", event, overrideButton });
    if (report.data) host.onData(report.data, report.binary ? { binary: true } : undefined);
  }
}

function emitWheelData(host: GhosttyInputHost, core: GhosttyTerminalCore, rows: number, e: WheelEvent): void {
  if (core.isMouseTracking() && !e.altKey) {
    emitWheelMouseReports(host, core, rows, e);
    return;
  }
  if (core.isAlternateScreen()) {
    const up = core.isApplicationCursorKeys() ? "\x1bOA" : "\x1b[A";
    const down = core.isApplicationCursorKeys() ? "\x1bOB" : "\x1b[B";
    host.onData((rows < 0 ? up : down).repeat(Math.abs(rows)));
    return;
  }
  core.scroll(rows);
  host.requestRender(true);
  host.onScrollChange?.();
}

function isNativePasteShortcut(e: KeyboardEvent): boolean {
  return primaryMod(e) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "v";
}

function dispatchKeyDown(host: GhosttyInputHost, core: GhosttyTerminalCore, e: KeyboardEvent): void {
  if (handleScrollKey(host, core, e) || handleAppClipboardKey(host, core, e) || isNativePasteShortcut(e)) return;
  const nav = core.isAlternateScreen() ? null : promptNavSequence(e);
  if (nav) {
    e.preventDefault();
    return host.onData(nav);
  }
  if (shouldBubbleGlobalChord(e)) return;
  const encoded = core.encodeKey(e, "press");
  if (!encoded) return;
  e.preventDefault();
  core.clearSelection();
  core.scrollToBottom();
  host.onData(encoded);
  host.requestRender();
  host.onScrollChange?.();
}

function attachKeyboardAndIme(host: GhosttyInputHost): () => void {
  let composing = false;
  const { textarea } = host;

  const onKeyDown = (e: KeyboardEvent): void => {
    const core = host.getCore();
    if (!core || composing || e.isComposing || e.keyCode === 229) return;
    dispatchKeyDown(host, core, e);
  };
  const onPaste = (e: ClipboardEvent): void => {
    const text = e.clipboardData?.getData("text/plain") ?? "";
    if (!text) return;
    e.preventDefault();
    sendPasteText(host, text);
  };
  const onCompositionStart = (): void => {
    composing = true;
  };
  const onCompositionEnd = (e: CompositionEvent): void => {
    composing = false;
    const text = e.data || textarea.value;
    textarea.value = "";
    if (text) sendPasteText(host, text);
  };
  const onInput = (): void => {
    if (composing) return;
    const value = textarea.value;
    textarea.value = "";
    if (value) host.onData(value);
  };

  textarea.addEventListener("keydown", onKeyDown);
  textarea.addEventListener("paste", onPaste);
  textarea.addEventListener("compositionstart", onCompositionStart);
  textarea.addEventListener("compositionend", onCompositionEnd);
  textarea.addEventListener("input", onInput);
  return () => {
    textarea.removeEventListener("keydown", onKeyDown);
    textarea.removeEventListener("paste", onPaste);
    textarea.removeEventListener("compositionstart", onCompositionStart);
    textarea.removeEventListener("compositionend", onCompositionEnd);
    textarea.removeEventListener("input", onInput);
  };
}

interface SelectionState {
  dragging: boolean;
  anchor: { x: number; y: number } | null;
  lastClickTime: number;
  clickCount: number;
}

function tryOpenClickedLink(host: GhosttyInputHost, core: GhosttyTerminalCore, e: PointerEvent): boolean {
  if (e.button !== 0 || !primaryMod(e) || !host.onOpenUrl) return false;
  const cell = cellFromClientPoint(host, e.clientX, e.clientY);
  const url = linkAtCell(core, cell.x, cell.y);
  if (!url) return false;
  e.preventDefault();
  host.onOpenUrl(url);
  return true;
}

function beginTextSelection(
  host: GhosttyInputHost,
  core: GhosttyTerminalCore,
  e: PointerEvent,
  sel: SelectionState,
): void {
  e.preventDefault();
  const now = performance.now();
  sel.clickCount = now - sel.lastClickTime <= MULTI_CLICK_MS ? (sel.clickCount % 3) + 1 : 1;
  sel.lastClickTime = now;
  const cell = cellFromClientPoint(host, e.clientX, e.clientY);
  if (sel.clickCount === 2) core.selectWord(cell.x, cell.y);
  else if (sel.clickCount === 3) core.selectLine(cell.x, cell.y);
  else {
    core.clearSelection();
    sel.anchor = core.viewportPointToScreen(cell.x, cell.y);
    sel.dragging = sel.anchor !== null;
  }
  host.requestRender(true);
}

function attachPointerAndWheel(host: GhosttyInputHost): () => void {
  const sel: SelectionState = { dragging: false, anchor: null, lastClickTime: 0, clickCount: 0 };
  let wheelPixels = 0;

  const onPointerDown = (e: PointerEvent): void => {
    host.focus();
    const core = host.getCore();
    if (!core || tryOpenClickedLink(host, core, e)) return;
    if (core.isMouseTracking() && !e.altKey) {
      e.preventDefault();
      return sendMouseReport(host, core, "press", e);
    }
    if (e.button === 0) beginTextSelection(host, core, e, sel);
  };
  const onPointerMove = (e: PointerEvent): void => {
    const core = host.getCore();
    if (!core) return;
    if (sel.dragging && sel.anchor) {
      const cell = cellFromClientPoint(host, e.clientX, e.clientY);
      const end = core.viewportPointToScreen(cell.x, cell.y);
      if (!end) return;
      core.setSelection({ x: sel.anchor.x, y: sel.anchor.y, tag: 2 }, { x: end.x, y: end.y, tag: 2 });
      return host.requestRender(true);
    }
    const wantsMotion = core.isMouseTracking() && !e.altKey && (e.buttons !== 0 || core.isMouseAnyEventTracking());
    if (wantsMotion) sendMouseReport(host, core, "motion", e);
  };
  const onPointerUp = (e: PointerEvent): void => {
    if (sel.dragging) {
      sel.dragging = false;
      sel.anchor = null;
      return;
    }
    const core = host.getCore();
    if (core && core.isMouseTracking() && !e.altKey) sendMouseReport(host, core, "release", e);
  };
  const onWheel = (e: WheelEvent): void => {
    const core = host.getCore();
    if (!core) return;
    e.preventDefault();
    const metrics = host.getMetrics();
    const factor = e.deltaMode === 1 ? metrics.height : e.deltaMode === 2 ? host.container.clientHeight : 1;
    wheelPixels += e.deltaY * factor;
    const rows = Math.trunc(wheelPixels / metrics.height);
    if (rows === 0) return;
    wheelPixels -= rows * metrics.height;
    emitWheelData(host, core, rows, e);
  };

  host.container.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  host.container.addEventListener("wheel", onWheel, { passive: false });
  return () => {
    host.container.removeEventListener("pointerdown", onPointerDown);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    host.container.removeEventListener("wheel", onWheel);
  };
}

/** Attach keyboard, IME, clipboard, wheel, mouse-tracking, and selection listeners to a Ghostty surface. */
export function attachGhosttyInput(host: GhosttyInputHost): () => void {
  const detachKeyboard = attachKeyboardAndIme(host);
  const detachPointer = attachPointerAndWheel(host);
  return () => {
    detachKeyboard();
    detachPointer();
  };
}
