import type { NativeImage, Session, WebContents } from "electron";
import type { CanvasLiveFrameInput, CanvasLiveFrameSpec } from "$shared/ipc";

export const WIDGET_SANDBOX_URL = "widget://sandbox";
export const WIDGET_SANDBOX_PARTITION = "canvas-widgets";
const WIDGET_MSG_PREFIX = "__CANVAS_WIDGET_MSG__";
let widgetSessionLocked = false;

/** Check whether a live-frame spec targets an isolated HTML widget rather than a localhost/https URL. */
export function isWidgetHtmlSpec(spec: CanvasLiveFrameSpec): boolean {
  return spec.url === WIDGET_SANDBOX_URL && typeof spec.html === "string" && spec.html.trim().length > 0;
}

/** Encode a self-contained widget HTML document as an offline `data:text/html` URL. */
export function toWidgetDataUrl(html: string): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

/** Lock down the ephemeral `canvas-widgets` session to cancel every network request outside `data:text/html`. */
export function ensureLockedWidgetSession(ses: Session): void {
  if (widgetSessionLocked) return;
  widgetSessionLocked = true;
  ses.webRequest.onBeforeRequest((details, callback) => {
    const allowed = details.url.startsWith("data:text/html") || details.url === "about:blank";
    callback({ cancel: !allowed });
  });
}

/** Parse a `__CANVAS_WIDGET_MSG__` console message emitted by `widget-srcdoc.ts` in offscreen `WebContents`. */
export function parseWidgetConsoleMessage(message: string): unknown | null {
  if (!message.startsWith(WIDGET_MSG_PREFIX)) return null;
  try {
    return JSON.parse(message.slice(WIDGET_MSG_PREFIX.length)) as unknown;
  } catch {
    return null;
  }
}

/** Push external CRDT `state_json` into a running offscreen HTML widget without reloading it. */
export function pushWidgetStateToWebContents(wc: WebContents, stateJson: string): void {
  try {
    const parsed: unknown = JSON.parse(stateJson);
    const serialized = JSON.stringify(parsed);
    if (typeof serialized !== "string") return;
    void wc
      .executeJavaScript(`window.__applyWidgetState && window.__applyWidgetState(${serialized});`, true)
      .catch(() => {});
  } catch {
    // Ignore malformed JSON state updates.
  }
}

/** Forward a validated mouse, wheel, or keyboard event to an offscreen Electron `WebContents`. */
export function dispatchLiveFrameInput(wc: WebContents, event: CanvasLiveFrameInput): void {
  if (event.type === "mouseWheel") {
    wc.sendInputEvent({
      type: "mouseWheel",
      x: Math.round(event.x),
      y: Math.round(event.y),
      deltaX: Math.round(event.deltaX),
      deltaY: Math.round(event.deltaY),
      canScroll: true,
    });
    return;
  }
  if (event.type === "mouseDown" || event.type === "mouseUp" || event.type === "mouseMove") {
    wc.sendInputEvent({
      type: event.type,
      x: Math.round(event.x),
      y: Math.round(event.y),
      button: event.button ?? "left",
      clickCount: event.clickCount ?? 1,
    });
    return;
  }
  if (event.type === "keyDown" || event.type === "keyUp" || event.type === "char") {
    wc.sendInputEvent({ type: event.type, keyCode: event.keyCode });
  }
}

const MAX_SNAPSHOT_BYTES = 512 * 1024;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** Validate that a Live App Frame URL is an allowed loopback `http:` or `https:` URL. */
export function isAllowedElectronLiveFrameUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol === "https:") return true;
  return parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
}

/** Encode a `NativeImage` into a validated PNG/JPEG data URL guaranteed within 512 KB. */
export function encodeBoundedNativeSnapshot(image: NativeImage): string | null {
  if (image.isEmpty()) return null;
  const pngUrl = `data:image/png;base64,${image.toPNG().toString("base64")}`;
  if (Buffer.byteLength(pngUrl, "utf8") <= MAX_SNAPSHOT_BYTES) return pngUrl;

  for (const quality of [88, 72]) {
    const jpgUrl = `data:image/jpeg;base64,${image.toJPEG(quality).toString("base64")}`;
    if (Buffer.byteLength(jpgUrl, "utf8") <= MAX_SNAPSHOT_BYTES) return jpgUrl;
  }
  const { width, height } = image.getSize();
  const longest = Math.max(width, height);
  if (longest <= 0) return null;
  for (const maxEdge of [1024, 768, 512]) {
    const scale = Math.min(1, maxEdge / longest);
    const resized = image.resize({
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
      quality: "good",
    });
    for (const quality of [82, 62, 45]) {
      const jpgUrl = `data:image/jpeg;base64,${resized.toJPEG(quality).toString("base64")}`;
      if (Buffer.byteLength(jpgUrl, "utf8") <= MAX_SNAPSHOT_BYTES) return jpgUrl;
    }
  }
  return null;
}

export const DESIGN_LINT_SCRIPT = `(() => {
  const issues = [];
  const docEl = document.documentElement;
  const overflowPx = Math.max(0, Math.round(docEl.scrollWidth - docEl.clientWidth));
  if (overflowPx > 2) {
    issues.push({
      severity: "warn",
      kind: "overflow",
      message: "Horizontal overflow of " + overflowPx + "px at viewport width " + docEl.clientWidth + "px",
    });
  }
  let brokenImages = 0;
  for (const img of document.querySelectorAll("img")) {
    if (img.complete && img.naturalWidth === 0) {
      brokenImages++;
      if (brokenImages <= 4) {
        issues.push({ severity: "error", kind: "broken-image", message: "Broken <img>: " + (img.getAttribute("src") || "(empty)") });
      }
    }
  }
  let tinyTextCount = 0;
  for (const el of document.querySelectorAll("p,span,a,button,label,li,td,th,div")) {
    if (el.children.length > 0 || !(el.textContent || "").trim()) continue;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") continue;
    const fs = parseFloat(style.fontSize);
    if (Number.isFinite(fs) && fs > 0 && fs < 11) tinyTextCount++;
  }
  if (tinyTextCount > 0) {
    issues.push({ severity: "warn", kind: "tiny-text", message: tinyTextCount + " text leaf node(s) smaller than 11px" });
  }
  for (const btn of document.querySelectorAll("button")) {
    const label = (btn.textContent || "").trim() || btn.getAttribute("aria-label") || btn.getAttribute("title") || "";
    if (!label && issues.length < 16) {
      issues.push({ severity: "warn", kind: "missing-label", message: "Button missing visible text or aria-label" });
    }
  }
  return {
    url: location.href,
    title: document.title || location.host,
    issues,
    metrics: { horizontalOverflowPx: overflowPx, brokenImages, tinyTextCount, consoleErrors: 0 },
  };
})()`;
