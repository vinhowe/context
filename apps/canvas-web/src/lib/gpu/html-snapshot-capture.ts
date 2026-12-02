import { isSafeImageDataUrl } from "../wasm/widget-types.ts";
import { buildRestingWidgetSrcdoc } from "../widget-srcdoc.ts";

const MAX_CSS_DIM = 2048;
const MIN_CSS_DIM = 32;
const CAPTURE_TIMEOUT_MS = 1200;

interface Drawable2dContextLike {
  drawElementImage?: (...args: [el: Element, x: number, y: number, w?: number, h?: number]) => void;
}

export function clampWidgetCssDim(value: number): number {
  if (!Number.isFinite(value)) return 240;
  return Math.max(MIN_CSS_DIM, Math.min(MAX_CSS_DIM, Math.round(value)));
}

export function createRestingWidgetIframe(nodeId: string): HTMLIFrameElement {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("drawable", "");
  iframe.setAttribute("sandbox", "allow-same-origin");
  iframe.setAttribute("inert", "");
  iframe.setAttribute("aria-hidden", "true");
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.setAttribute("data-canvas-html-widget", nodeId);
  iframe.tabIndex = -1;
  iframe.style.cssText =
    "position:absolute;top:0;left:0;border:0;margin:0;padding:0;pointer-events:none;background:transparent;";
  return iframe;
}

function blobToDataUrl(blob: Blob): Promise<string | null> {
  return new Promise((resolve) => {
    if (typeof FileReader === "undefined") {
      resolve(null);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

async function encodeCanvasAsync(canvas: HTMLCanvasElement, mime: string, quality?: number): Promise<string | null> {
  if (typeof canvas.toBlob === "function") {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, quality));
    if (blob) return blobToDataUrl(blob);
  }
  return quality === undefined ? canvas.toDataURL(mime) : canvas.toDataURL(mime, quality);
}

async function encodeBoundedCanvasSnapshot(canvas: HTMLCanvasElement): Promise<string | null> {
  for (const [mime, quality] of [
    ["image/webp", 0.9] as const,
    ["image/png", undefined] as const,
    ["image/jpeg", 0.85] as const,
    ["image/jpeg", 0.65] as const,
  ]) {
    try {
      const url = await encodeCanvasAsync(canvas, mime, quality);
      if (url && isSafeImageDataUrl(url)) return url;
    } catch {
      return null;
    }
  }
  return null;
}

function isHostDarkTheme(): boolean {
  if (typeof document === "undefined") return false;
  return (
    document.documentElement.classList.contains("dark") ||
    (typeof globalThis.matchMedia === "function" && globalThis.matchMedia("(prefers-color-scheme: dark)").matches)
  );
}

function waitForIframePaint(iframe: HTMLIFrameElement, srcdoc: string, shouldAbort?: () => boolean): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(!shouldAbort?.()), CAPTURE_TIMEOUT_MS);
    iframe.addEventListener(
      "load",
      () => {
        clearTimeout(timer);
        if (shouldAbort?.()) {
          resolve(false);
          return;
        }
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(!shouldAbort?.())));
      },
      { once: true },
    );
    iframe.srcdoc = srcdoc;
  });
}

function createProbeDrawableCanvas(
  cssW: number,
  cssH: number,
): {
  canvas: HTMLCanvasElement;
  ctx: Drawable2dContextLike;
  pxW: number;
  pxH: number;
} | null {
  const canvas = document.createElement("canvas");
  if (!("content" in canvas)) return null;
  // invariant-ignore: no-canvas2d-in-gpu -- 1x1 offscreen feature probe for Chrome drawElementImage; not a 2D renderer fallback
  const ctx = canvas.getContext("2d") as Drawable2dContextLike | null;
  if (!ctx || typeof ctx.drawElementImage !== "function") return null;
  const scale = Math.min(2, Math.max(1, globalThis.devicePixelRatio || 1));
  const pxW = Math.min(1024, Math.round(cssW * scale));
  const pxH = Math.min(1024, Math.round(cssH * scale));
  canvas.width = pxW;
  canvas.height = pxH;
  canvas.setAttribute("content", "drawable");
  canvas.style.cssText = `position:fixed;left:0;top:0;width:${cssW}px;height:${cssH}px;opacity:0.001;pointer-events:none;z-index:-1;`;
  return { canvas, ctx, pxW, pxH };
}

async function drawAndEncodeProbe(
  probe: { canvas: HTMLCanvasElement; ctx: Drawable2dContextLike; pxW: number; pxH: number },
  iframe: HTMLIFrameElement,
  srcdoc: string,
  shouldAbort?: () => boolean,
): Promise<string | null> {
  if (!(await waitForIframePaint(iframe, srcdoc, shouldAbort))) return null;
  probe.ctx.drawElementImage?.(iframe, 0, 0, probe.pxW, probe.pxH);
  return shouldAbort?.() ? null : await encodeBoundedCanvasSnapshot(probe.canvas);
}

/** Rasterize a scriptless resting widget HTML snapshot via 2D HTML-in-Canvas when supported by the browser. */
export async function captureHtmlSnapshotDataUrl(opts: {
  html: string;
  title?: string | null | undefined;
  isDark?: boolean | undefined;
  width: number;
  height: number;
  shouldAbort?: (() => boolean) | undefined;
}): Promise<string | null> {
  if (typeof document === "undefined" || opts.html.trim().length === 0 || opts.shouldAbort?.()) return null;
  const cssW = clampWidgetCssDim(opts.width);
  const cssH = clampWidgetCssDim(opts.height);
  const probe = createProbeDrawableCanvas(cssW, cssH);
  if (!probe) return null;

  const iframe = createRestingWidgetIframe("snapshot-capture");
  iframe.style.width = `${cssW}px`;
  iframe.style.height = `${cssH}px`;
  probe.canvas.appendChild(iframe);
  document.body.appendChild(probe.canvas);

  try {
    const srcdoc = buildRestingWidgetSrcdoc({
      html: opts.html,
      title: opts.title,
      isDark: opts.isDark ?? isHostDarkTheme(),
    });
    return await drawAndEncodeProbe(probe, iframe, srcdoc, opts.shouldAbort);
  } catch {
    return null;
  } finally {
    iframe.srcdoc = "";
    probe.canvas.remove();
  }
}
