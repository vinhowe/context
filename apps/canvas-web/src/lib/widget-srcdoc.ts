import { staticCall } from "./wasm/client-delegates.ts";
import { buildCanvasCaptureScaleShimSnippet } from "./widget-canvas-capture-shim.ts";

export const WIDGET_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none';";

export const WIDGET_RESTING_CSP =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none';";

interface BuildWidgetSrcdocArgs {
  html: string;
  stateJson: string;
  widgetId: string;
  title?: string | null | undefined;
  isDark?: boolean | undefined;
  /** Optional host-synced FPS cap (Hz) for sandboxed OOPIF widgets whose rAF can desync from display VSync. */
  maxFps?: number | undefined;
  /** Enable Chromium 156 / Electron 45 `captureElementImage` `<canvas>` scale compensation inside live widgets. */
  shimCanvasCaptureScale?: boolean | undefined;
}

interface BuildRestingWidgetSrcdocArgs {
  html: string;
  title?: string | null | undefined;
  isDark: boolean;
}

const WIDGET_THEME_CSS =
  ":root{color-scheme:light dark;--ctx-bg:oklch(0.985 0 0);--ctx-surface:oklch(1 0 0);--ctx-fg:oklch(0.205 0 0);--ctx-muted:oklch(0.556 0 0);--ctx-border:oklch(0.922 0 0);--ctx-accent:oklch(0.546 0.215 262.88)}" +
  "@media(prefers-color-scheme:dark){:root{--ctx-bg:oklch(0.145 0 0);--ctx-surface:oklch(0.205 0 0);--ctx-fg:oklch(0.985 0 0);--ctx-muted:oklch(0.708 0 0);--ctx-border:oklch(0.32 0 0);--ctx-accent:oklch(0.68 0.18 262.88)}}" +
  'html[data-theme="light"]{color-scheme:light;--ctx-bg:oklch(0.985 0 0);--ctx-surface:oklch(1 0 0);--ctx-fg:oklch(0.205 0 0);--ctx-muted:oklch(0.556 0 0);--ctx-border:oklch(0.922 0 0);--ctx-accent:oklch(0.546 0.215 262.88)}' +
  'html[data-theme="dark"]{color-scheme:dark;--ctx-bg:oklch(0.145 0 0);--ctx-surface:oklch(0.205 0 0);--ctx-fg:oklch(0.985 0 0);--ctx-muted:oklch(0.708 0 0);--ctx-border:oklch(0.32 0 0);--ctx-accent:oklch(0.68 0.18 262.88)}' +
  "*,*::before,*::after{box-sizing:border-box}" +
  "html,body{margin:0;width:100%;height:100%;overflow:hidden;font-family:system-ui,-apple-system,sans-serif;background:var(--ctx-surface);color:var(--ctx-fg)}" +
  ".empty{display:flex;align-items:center;justify-content:center;width:100%;height:100%;font-size:13px;color:var(--ctx-muted)}";

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function nonEmptyOr(raw: string | null | undefined, fallback: string): string {
  const trimmed = raw?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : fallback;
}

/** Parse a widget `state_json` string safely at the sandbox boundary. */
export function parseWidgetStateJson(stateJson: string): { value: unknown } | null {
  try {
    return { value: JSON.parse(stateJson) as unknown };
  } catch {
    return null;
  }
}

const BLOCKED_RESTING_TAGS = new Set([
  "script",
  "noscript",
  "iframe",
  "object",
  "embed",
  "applet",
  "frame",
  "frameset",
  "meta",
  "base",
  "link",
  "svg",
  "math",
  "template",
  "portal",
  "form",
  "foreignobject",
]);

function isBlockedRestingTag(rawTagName: string): boolean {
  const lower = rawTagName.toLowerCase();
  const colon = lower.indexOf(":");
  const local = colon >= 0 ? lower.slice(colon + 1) : lower;
  return BLOCKED_RESTING_TAGS.has(lower) || BLOCKED_RESTING_TAGS.has(local);
}

function decodeHtmlNumericEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#([0-9]+);?/g, (_, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    });
}

function stripAsciiControlAndSpace(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code > 0x20 && code !== 0x7f) out += raw[i];
  }
  return out;
}

function hasDangerousRestingAttrValue(rawValue: string): boolean {
  const compact = stripAsciiControlAndSpace(decodeHtmlNumericEntities(rawValue)).toLowerCase();
  return (
    compact.startsWith("javascript:") ||
    compact.startsWith("vbscript:") ||
    compact.startsWith("data:text/html") ||
    compact.startsWith("data:image/svg+xml")
  );
}

function sanitizeDomTree(root: ParentNode): void {
  for (const el of [...root.querySelectorAll("*")]) {
    if (isBlockedRestingTag(el.tagName)) {
      el.remove();
      continue;
    }
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      if (
        name.startsWith("on") ||
        name === "srcdoc" ||
        name === "formaction" ||
        name.startsWith("xmlns") ||
        hasDangerousRestingAttrValue(attr.value)
      ) {
        el.removeAttribute(attr.name);
      }
    }
  }
}

const BLOCKED_PAIR_TAG_RE =
  /<\s*((?:[a-z0-9_-]+:)?(?:script|noscript|iframe|object|embed|applet|frame|frameset|svg|math|template|portal|form|foreignobject))\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi;
const BLOCKED_SINGLE_TAG_RE =
  /<\s*\/?\s*(?:[a-z0-9_-]+:)?(?:script|noscript|iframe|object|embed|applet|frame|frameset|meta|base|link|svg|math|template|portal|form|foreignobject)\b[^>]*\/?>/gi;
const DANGEROUS_ATTR_RE =
  /(?:[\s/]+|(?<=["']))(?:on[a-z0-9_-]*|srcdoc|formaction|xmlns(?::[a-z0-9_-]+)?)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const ATTR_VALUE_RE = /=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;

function neutralizeDangerousAttrValues(html: string): string {
  return html.replace(ATTR_VALUE_RE, (full, dq: string | undefined, sq: string | undefined, uq: string | undefined) => {
    const val = dq ?? sq ?? uq ?? "";
    return hasDangerousRestingAttrValue(val) ? '="blocked:"' : full;
  });
}

function sanitizeRestingHtmlFallback(rawHtml: string): string {
  let out = rawHtml.replaceAll("\0", "");
  const MAX_PASSES = 64;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const next = neutralizeDangerousAttrValues(
      out.replace(BLOCKED_PAIR_TAG_RE, "").replace(BLOCKED_SINGLE_TAG_RE, "").replace(DANGEROUS_ATTR_RE, " "),
    )
      .replace(/\b(?:javascript|vbscript)\s*:/gi, "blocked:")
      .replace(/\bdata\s*:\s*(?:text\/html|image\/svg\+xml)/gi, "blocked:");
    if (next === out) return out;
    out = next;
  }
  return "";
}

/** Strip scripts, nested frames, meta/base tags, SVG/MathML, and inline handlers for scriptless resting HTML-in-Canvas. */
export function sanitizeRestingWidgetHtml(rawHtml: string): string {
  if (typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(rawHtml, "text/html");
    const headStyles = [...doc.head.querySelectorAll("style")].map((el) => {
      sanitizeDomTree(el);
      return el.outerHTML;
    });
    sanitizeDomTree(doc.body);
    return `${headStyles.join("")}${doc.body.innerHTML}`;
  }
  return sanitizeRestingHtmlFallback(rawHtml);
}

/** Build an offline-safe, CSP-locked HTML5 `srcdoc` document for a single sandboxed interactive widget. */
export function buildWidgetSrcdoc(args: BuildWidgetSrcdocArgs): string {
  return staticCall<string>("build_widget_srcdoc", {
    spec_json: JSON.stringify({
      host: "web",
      widget_id: args.widgetId,
      title: args.title ?? null,
      html: args.html,
      state_json: args.stateJson,
      is_dark: args.isDark ?? null,
      max_fps: args.maxFps ?? null,
      extra_bootstrap_js: args.shimCanvasCaptureScale ? buildCanvasCaptureScaleShimSnippet() : null,
    }),
  });
}

/** Build a scriptless, CSP-locked `srcdoc` document for resting WebGPU HTML-in-Canvas compositing. */
export function buildRestingWidgetSrcdoc(args: BuildRestingWidgetSrcdocArgs): string {
  const titleText = escapeHtml(nonEmptyOr(args.title, "Widget"));
  const safeBody = sanitizeRestingWidgetHtml(args.html).trim();
  const bodyHtml = safeBody.length > 0 ? safeBody : `<div class="empty">${titleText}</div>`;
  const themeAttr = args.isDark ? ' data-theme="dark"' : ' data-theme="light"';
  return `<!doctype html><html lang="en"${themeAttr}><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${WIDGET_RESTING_CSP}"><title>${titleText}</title><style>${WIDGET_THEME_CSS}</style></head><body>${bodyHtml}</body></html>`;
}

function formatScalarPreview(value: unknown): string | null {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return null;
}

/** Format a concise, single-line summary from widget JSON state for declarative previews. */
export function formatWidgetStatePreview(stateJson: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stateJson) as unknown;
  } catch {
    return "";
  }
  if (typeof parsed === "string") return parsed.trim().slice(0, 80);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return "";
  const pairs: string[] = [];
  for (const [k, v] of Object.entries(parsed)) {
    if (pairs.length >= 3) break;
    const scalar = formatScalarPreview(v);
    pairs.push(scalar !== null ? `${k}=${scalar}` : k);
  }
  return pairs.join(", ").slice(0, 80);
}

function escapeSvgText(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export interface WidgetWatchdog {
  arm(): void;
  disarm(): void;
  isArmed(): boolean;
}

/** Create a timeout watchdog to isolate unresponsive or hung sandboxed widgets. */
export function createWidgetWatchdog(timeoutMs: number, onTimeout: () => void): WidgetWatchdog {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    arm() {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        onTimeout();
      }, timeoutMs);
    },
    disarm() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
    isArmed: () => timer !== null,
  };
}

/** Synthesize a deterministic, script-free SVG data-URL snapshot when a widget deactivates without raster capture. */
export function synthesizeWidgetSnapshotDataUrl(opts: {
  title: string;
  summary?: string | null | undefined;
  stateJson: string;
}): string {
  const safeTitle = escapeSvgText(nonEmptyOr(opts.title, "Widget").slice(0, 42));
  const summaryTrimmed = opts.summary?.trim() ?? "";
  const preview = formatWidgetStatePreview(opts.stateJson);
  const subtitleRaw = summaryTrimmed.length > 0 ? summaryTrimmed : preview.length > 0 ? preview : "Interactive widget";
  const safeSub = escapeSvgText(subtitleRaw.slice(0, 56));
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200">' +
    '<rect x="1" y="1" width="318" height="198" rx="12" fill="#fafafa" stroke="#e4e4e7"/>' +
    `<text x="20" y="38" font-family="system-ui,-apple-system,sans-serif" font-size="14" font-weight="600" fill="#18181b">${safeTitle}</text>` +
    `<text x="20" y="64" font-family="system-ui,-apple-system,sans-serif" font-size="12" fill="#71717a">${safeSub}</text>` +
    "</svg>";
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
