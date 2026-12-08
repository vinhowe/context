import type { HandlerDetails } from "electron";

export const DEFAULT_BROWSER_URL = "https://www.google.com";
const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const KNOWN_SCHEMES = new Set([
  "http:",
  "https:",
  "file:",
  "about:",
  "chrome:",
  "chrome-extension:",
  "data:",
  "blob:",
  "mailto:",
  "tel:",
  "slack:",
  "vscode:",
  "zoommtg:",
  "facetime:",
  "maps:",
]);
const HOST_PORT_RE = /^[a-z0-9.-]+:\d+(?:\/.*)?$/i;
const LOCALHOST_RE = /^localhost(?:\/.*)?$/i;

export function normalizeBrowserUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_BROWSER_URL;
  if (HOST_PORT_RE.test(trimmed) || LOCALHOST_RE.test(trimmed)) return `http://${trimmed}`;
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*:)/.exec(trimmed)?.[1]?.toLowerCase();
  if (scheme && KNOWN_SCHEMES.has(scheme)) return trimmed;
  if (trimmed.includes(".") && !trimmed.includes(" ")) return `https://${trimmed}`;
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}

export function chromeUserAgent(): string {
  const chrome = process.versions.chrome || "156.0.0.0";
  return process.platform === "darwin"
    ? `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`
    : `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
}

export function nextZoom(current: number, delta: "in" | "out" | "reset"): number {
  if (delta === "reset") return 1;
  if (delta === "in") return ZOOM_STEPS.find((z) => z > current + 0.01) ?? 3;
  return [...ZOOM_STEPS].reverse().find((z) => z < current - 0.01) ?? 0.5;
}

const INTERNAL_OR_BLOCKED_SCHEMES = new Set([
  "http:",
  "https:",
  "about:",
  "chrome:",
  "chrome-extension:",
  "devtools:",
  "view-source:",
  "data:",
  "blob:",
  "file:",
  "javascript:",
  "vbscript:",
  "ws:",
  "wss:",
]);

export function isExternalUrl(raw: string): boolean {
  try {
    const protocol = new URL(raw).protocol.toLowerCase();
    return Boolean(protocol) && !INTERNAL_OR_BLOCKED_SCHEMES.has(protocol);
  } catch {
    return false;
  }
}

export function isPopupWindow(details: HandlerDetails): boolean {
  return details.disposition === "new-window" || /\b(width|height)=/i.test(details.features);
}

export function formatPopupTitle(rawUrl: string, pageTitle: string): string {
  try {
    const u = new URL(rawUrl);
    const prefix = u.protocol === "https:" ? u.host : `${u.protocol}//${u.host}`;
    return pageTitle && pageTitle !== rawUrl ? `${prefix}: ${pageTitle}` : prefix;
  } catch {
    return pageTitle || rawUrl || "Popup";
  }
}

export function buildLoadErrorUrl(failedUrl: string, errorCode: number, errorDesc: string): string {
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Could not load page</title><style>
    *{box-sizing:border-box;margin:0;padding:0}
    :root{color-scheme:light dark}
    html,body{background:#fafafa;color:#171717}
    body{min-height:100vh;display:grid;place-items:center;font:13px -apple-system,BlinkMacSystemFont,sans-serif;padding:24px}
    main{max-width:460px;width:100%;border:1px solid #e5e5e5;border-radius:10px;padding:20px;background:#ffffff}
    h1{font-size:15px;font-weight:600;margin-bottom:8px}
    p{color:#525252;line-height:1.45;margin-bottom:12px;word-break:break-word}
    code{font-family:ui-monospace,SFMono-Regular,monospace;font-size:11px;color:#737373;display:block;margin-bottom:16px}
    a{display:inline-block;padding:6px 14px;border-radius:6px;background:#171717;color:#fafafa;text-decoration:none;font-weight:500;font-size:12px}
    @media(prefers-color-scheme:dark){
      html,body{background:#141414;color:#e5e5e5}
      main{border-color:#2a2a2a;background:#1a1a1a}
      p{color:#a3a3a3}
      code{color:#8a8a8a}
      a{background:#e5e5e5;color:#141414}
    }
  </style></head><body><main>
    <h1>This site can’t be reached</h1>
    <p>${esc(failedUrl)}</p>
    <code>${esc(errorDesc)} (${String(errorCode)})</code>
    <a href="${esc(failedUrl)}">Try again</a>
  </main></body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}
