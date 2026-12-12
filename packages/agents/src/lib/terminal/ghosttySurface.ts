// Framework-agnostic DOM host for libghostty-vt WASM + Canvas 2D rendering.
// Reuses vendor/t3code's GhosttyTerminalCore and renderGhosttySnapshot directly.
import { GhosttyTerminalCore, type GhosttySnapshot, type GhosttyTheme } from "$ghostty/core";
import {
  measureGhosttyCell,
  renderGhosttySnapshot,
  terminalGridSize,
  type GhosttyCellMetrics,
} from "$ghostty/renderer";
import { attachGhosttyInput } from "./ghosttyInput";
import {
  DEFAULT_TERMINAL_FONT_FAMILY,
  DEFAULT_TERMINAL_FONT_SIZE,
  ensureTerminalSymbolsFont,
  readTerminalThemeFromDom,
} from "./terminalTheme";

export interface GhosttySurfaceOptions {
  readonly container: HTMLElement;
  readonly fontSize?: number | undefined;
  readonly onData: (data: string, opts?: { readonly binary?: boolean }) => void;
  readonly onReply: (data: string) => void;
  readonly onResize: (cols: number, rows: number) => void;
  readonly onClear?: (() => void) | undefined;
  readonly onOpenUrl?: ((url: string) => void) | undefined;
  readonly onScrollStateChange?: ((atBottom: boolean) => void) | undefined;
}

const SURFACE_PADDING = 6;
const CURSOR_BLINK_MS = 530;
const SYNC_OUTPUT_TIMEOUT_MS = 500;
const MIN_THUMB_PX = 20;

function createCanvasElement(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.style.display = "block";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  return canvas;
}

function createInputTextarea(): HTMLTextAreaElement {
  const textarea = document.createElement("textarea");
  textarea.autocapitalize = "off";
  textarea.autocomplete = "off";
  textarea.spellcheck = false;
  textarea.setAttribute("aria-label", "Terminal input");
  textarea.style.cssText =
    "position:absolute;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;resize:none;border:0;padding:0;";
  return textarea;
}

function createScrollbarElements(): { track: HTMLDivElement; thumb: HTMLDivElement } {
  const track = document.createElement("div");
  track.style.cssText =
    "position:absolute;top:4px;right:2px;bottom:4px;width:6px;pointer-events:none;opacity:0;transition:opacity 120ms ease;";
  const thumb = document.createElement("div");
  thumb.style.cssText =
    "position:absolute;left:0;right:0;border-radius:999px;background:color-mix(in oklch, var(--foreground) 30%, transparent);";
  track.appendChild(thumb);
  return { track, thumb };
}

export class GhosttySurface {
  private readonly container: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly textarea: HTMLTextAreaElement;
  private readonly scrollTrack: HTMLDivElement;
  private readonly scrollThumb: HTMLDivElement;
  private readonly options: GhosttySurfaceOptions;
  private readonly fontSize: number;
  private readonly fontFamily = DEFAULT_TERMINAL_FONT_FAMILY;

  private core: GhosttyTerminalCore | null = null;
  private theme: GhosttyTheme;
  private metrics: GhosttyCellMetrics;
  private localGrid = { cols: 80, rows: 24 };
  private sharedGrid: { readonly cols: number; readonly rows: number } | null = null;
  private activeGrid = { cols: 80, rows: 24 };
  private pendingOps: Array<() => void> = [];
  private disposed = false;
  private focused = false;
  private cursorOn = true;
  private previousCursorY: number | null = null;
  private rafId: number | null = null;
  private forceFullNext = true;
  private blinkTimer: ReturnType<typeof setInterval> | null = null;
  private syncTimer: ReturnType<typeof setTimeout> | null = null;
  private lastAtBottom = true;
  private resizeObserver: ResizeObserver | null = null;
  private detachInput: (() => void) | null = null;

  constructor(options: GhosttySurfaceOptions) {
    this.options = options;
    this.container = options.container;
    this.fontSize = options.fontSize ?? DEFAULT_TERMINAL_FONT_SIZE;
    this.theme = readTerminalThemeFromDom(this.container);
    this.canvas = createCanvasElement();
    const ctx = this.canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("2D canvas context unavailable for terminal");
    this.ctx = ctx;
    this.textarea = createInputTextarea();
    const scroll = createScrollbarElements();
    this.scrollTrack = scroll.track;
    this.scrollThumb = scroll.thumb;

    this.container.style.position = "relative";
    this.container.style.overflow = "hidden";
    this.container.append(this.canvas, this.textarea, this.scrollTrack);

    this.metrics = measureGhosttyCell(this.ctx, this.fontSize, this.fontFamily);
    this.mountListeners();
    void this.initializeCore();
  }

  private mountListeners(): void {
    this.textarea.addEventListener("focus", this.onFocus);
    // invariant-ignore: no-raw-dom-focus-loss -- pure Canvas2D terminal surface; mutates no Svelte state
    this.textarea.addEventListener("blur", this.onBlur);
    this.detachInput = attachGhosttyInput({
      container: this.container,
      textarea: this.textarea,
      padding: SURFACE_PADDING,
      getCore: () => this.core,
      getMetrics: () => this.metrics,
      getGrid: () => this.activeGrid,
      focus: () => this.focus(),
      requestRender: (full) => this.requestRender(full),
      onData: this.options.onData,
      onClear: this.options.onClear,
      onOpenUrl: this.options.onOpenUrl,
      onScrollChange: () => this.notifyScrollState(),
    });
    this.resizeObserver = new ResizeObserver(() => this.fit());
    this.resizeObserver.observe(this.container);
  }

  private async initializeCore(): Promise<void> {
    this.measureAndSizeCanvas();
    const core = await GhosttyTerminalCore.create(
      this.activeGrid.cols,
      this.activeGrid.rows,
      Math.round(this.metrics.width),
      Math.round(this.metrics.height),
      this.theme,
      (reply) => this.options.onReply(reply),
    );
    if (this.disposed) {
      core.dispose();
      return;
    }
    this.core = core;
    this.applyActiveGrid();
    const queued = this.pendingOps;
    this.pendingOps = [];
    for (const op of queued) op();
    this.requestRender(true);
    void ensureTerminalSymbolsFont().then(() => {
      if (this.disposed) return;
      this.metrics = measureGhosttyCell(this.ctx, this.fontSize, this.fontFamily);
      this.fit();
      this.requestRender(true);
    });
  }

  private readonly onFocus = (): void => {
    this.focused = true;
    this.cursorOn = true;
    this.updateBlinkTimer();
    const seq = this.core?.encodeFocus(true);
    if (seq) this.options.onData(seq);
    this.requestRender(true);
  };

  private readonly onBlur = (): void => {
    this.focused = false;
    this.cursorOn = true;
    this.updateBlinkTimer();
    const seq = this.core?.encodeFocus(false);
    if (seq) this.options.onData(seq);
    this.requestRender(true);
  };

  private updateBlinkTimer(): void {
    if (this.blinkTimer !== null) {
      clearInterval(this.blinkTimer);
      this.blinkTimer = null;
    }
    if (!this.focused) return;
    this.blinkTimer = setInterval(() => {
      this.cursorOn = !this.cursorOn;
      this.requestRender(false);
    }, CURSOR_BLINK_MS);
  }

  private measureAndSizeCanvas(): boolean {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (width <= 0 || height <= 0) return false;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const backingW = Math.round(width * dpr);
    const backingH = Math.round(height * dpr);
    if (this.canvas.width !== backingW || this.canvas.height !== backingH) {
      this.canvas.width = backingW;
      this.canvas.height = backingH;
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.forceFullNext = true;
    }
    const next = terminalGridSize(width, height, this.metrics, SURFACE_PADDING);
    const changed = next.cols !== this.localGrid.cols || next.rows !== this.localGrid.rows;
    this.localGrid = next;
    return changed;
  }

  private applyActiveGrid(): void {
    const target = this.sharedGrid ?? this.localGrid;
    const changed = target.cols !== this.activeGrid.cols || target.rows !== this.activeGrid.rows;
    this.activeGrid = { cols: target.cols, rows: target.rows };
    if (this.core) {
      this.core.resize(
        this.activeGrid.cols,
        this.activeGrid.rows,
        Math.round(this.metrics.width),
        Math.round(this.metrics.height),
      );
    }
    if (changed) this.forceFullNext = true;
  }

  fit(): void {
    if (this.disposed) return;
    const localChanged = this.measureAndSizeCanvas();
    this.applyActiveGrid();
    if (localChanged || this.core) {
      this.options.onResize(this.localGrid.cols, this.localGrid.rows);
    }
    this.requestRender(true);
  }

  setSharedGrid(grid: { readonly cols: number; readonly rows: number } | null): void {
    this.sharedGrid = grid;
    this.applyActiveGrid();
    this.requestRender(true);
  }

  setTheme(theme: GhosttyTheme): void {
    this.theme = theme;
    if (!this.core) {
      this.pendingOps.push(() => this.core?.setTheme(theme));
      return;
    }
    this.core.setTheme(theme);
    this.requestRender(true);
  }

  write(data: string): void {
    if (!data) return;
    if (!this.core) {
      this.pendingOps.push(() => this.write(data));
      return;
    }
    this.core.write(data, () => this.onSyncOutputEnd());
    this.scheduleRenderFromOutput();
  }

  resetAndWrite(data: string): void {
    if (!this.core) {
      this.pendingOps = [() => this.resetAndWrite(data)];
      return;
    }
    this.core.resetAndWrite(data);
    this.forceFullNext = true;
    this.scheduleRenderFromOutput();
  }

  private onSyncOutputEnd(): void {
    if (this.syncTimer !== null) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    this.requestRender(false);
  }

  private scheduleRenderFromOutput(): void {
    this.notifyScrollState();
    if (this.core?.isSynchronizedOutput()) {
      this.syncTimer ??= setTimeout(() => {
        this.syncTimer = null;
        this.core?.endSynchronizedOutput();
        this.requestRender(false);
      }, SYNC_OUTPUT_TIMEOUT_MS);
      return;
    }
    this.requestRender(false);
  }

  private notifyScrollState(): void {
    const atBottom = this.core ? this.core.isViewportActive() : true;
    if (atBottom !== this.lastAtBottom) {
      this.lastAtBottom = atBottom;
      this.options.onScrollStateChange?.(atBottom);
    }
    this.updateScrollbar();
  }

  private updateScrollbar(): void {
    const state = this.core?.scrollbarState();
    const trackH = this.scrollTrack.clientHeight;
    if (!state || state.total <= state.len || trackH <= 0) {
      this.scrollTrack.style.opacity = "0";
      return;
    }
    const thumbH = Math.max(MIN_THUMB_PX, Math.round((state.len / state.total) * trackH));
    const maxOffset = Math.max(1, state.total - state.len);
    const ratio = Math.min(1, Math.max(0, state.offset / maxOffset));
    const top = Math.round(ratio * (trackH - thumbH));
    this.scrollThumb.style.height = `${thumbH}px`;
    this.scrollThumb.style.transform = `translateY(${top}px)`;
    this.scrollTrack.style.opacity = state.offset < maxOffset ? "1" : "0.35";
  }

  requestRender(forceFull = false): void {
    if (this.disposed) return;
    if (forceFull) this.forceFullNext = true;
    if (this.rafId !== null) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.renderFrame();
    });
  }

  private renderFrame(): void {
    if (this.disposed || !this.core) return;
    const snapshot: GhosttySnapshot = this.core.snapshot();
    renderGhosttySnapshot({
      context: this.ctx,
      snapshot,
      metrics: this.metrics,
      fontSize: this.fontSize,
      fontFamily: this.fontFamily,
      padding: SURFACE_PADDING,
      forceFull: this.forceFullNext,
      cursorOn: this.cursorOn || !this.focused || !snapshot.cursorBlinking,
      previousCursorY: this.previousCursorY,
      focused: this.focused,
      ...(this.theme.selectionBackground !== undefined ? { selectionBackground: this.theme.selectionBackground } : {}),
    });
    this.previousCursorY = snapshot.cursorVisible ? snapshot.cursorY : null;
    this.forceFullNext = false;
    this.updateScrollbar();
  }

  focus(): void {
    this.textarea.focus({ preventScroll: true });
  }

  scrollToBottom(): void {
    this.core?.scrollToBottom();
    this.notifyScrollState();
    this.requestRender(true);
  }

  getSelection(): string {
    return this.core?.selectionText() ?? "";
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    if (this.blinkTimer !== null) clearInterval(this.blinkTimer);
    if (this.syncTimer !== null) clearTimeout(this.syncTimer);
    this.resizeObserver?.disconnect();
    this.detachInput?.();
    this.textarea.removeEventListener("focus", this.onFocus);
    this.textarea.removeEventListener("blur", this.onBlur);
    this.core?.dispose();
    this.core = null;
    this.canvas.remove();
    this.textarea.remove();
    this.scrollTrack.remove();
  }
}
