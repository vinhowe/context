// The renderer's pages, from app://sidebar/: a standard, secure origin, as the store needs (OPFS
// and the shared worker its windows share don't work from file://: docs/livestore.md). In dev,
// electron-vite's server instead.
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { net, protocol, type CustomScheme, type WebContents } from "electron";

export const APP_SCHEME: CustomScheme = {
  scheme: "app",
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true },
};

/** The page every window loads (a window of its own adds its hash). */
export function pageUrl(): string {
  return process.env.ELECTRON_RENDERER_URL ?? "app://sidebar/index.html";
}

const CANVAS_PROXY_PREFIX = "/canvas-proxy";
const WIDGET_SANDBOX_PATH = "/__widget-sandbox.html";
export const WIDGET_SANDBOX_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none';";

const WIDGET_SANDBOX_HTML =
  '<!doctype html><html><head><meta charset="utf-8">' +
  "<style>:root{color-scheme:light dark}html,body{margin:0;background:transparent}</style>" +
  "<script>(function(){" +
  'window.addEventListener("message",function onInit(ev){' +
  'if(ev.source!==window.parent||!ev.data||ev.data.type!=="renderWidgetSrcdoc"||typeof ev.data.html!=="string")return;' +
  'window.removeEventListener("message",onInit);' +
  "document.open();document.write(ev.data.html);document.close();" +
  '});window.parent.postMessage({type:"widgetHostReady"},"*");' +
  "})();</script></head><body></body></html>";

/** Serve an isolated HTML shell with widget-only CSP so `sandbox="allow-scripts"` iframes do not inherit the renderer's strict CSP. */
export function createWidgetSandboxResponse(): Response {
  return new Response(WIDGET_SANDBOX_HTML, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": WIDGET_SANDBOX_CSP,
      "cache-control": "no-store",
    },
  });
}

/** True when a subframe navigation target inside an app shell window is an allowed widget sandbox URL. */
export function isAllowedWidgetSubframeNav(targetUrl: string, appPageUrl = pageUrl()): boolean {
  if (targetUrl === "about:blank" || targetUrl === "about:srcdoc") return true;
  try {
    const parsed = new URL(targetUrl);
    if (parsed.pathname !== WIDGET_SANDBOX_PATH) return false;
    const allowed = new URL(appPageUrl);
    return parsed.protocol === allowed.protocol && parsed.host.length > 0 && parsed.host === allowed.host;
  } catch {
    return false;
  }
}

/** Block any subframe (sandboxed widget iframe) from navigating to external or non-sandbox URLs. */
export function guardWidgetSubframeNavigations(wc: WebContents, appPageUrl = pageUrl()): void {
  wc.on("will-frame-navigate", (details) => {
    if (!details.isMainFrame && !isAllowedWidgetSubframeNav(details.url, appPageUrl)) {
      details.preventDefault();
    }
  });
}

/** Map `/canvas-proxy/api/...` or `/canvas-proxy/health` to the upstream Canvas server URL. */
export function canvasProxyTarget(pathname: string, search: string, canvasServer: string): string | null {
  if (!pathname.startsWith(`${CANVAS_PROXY_PREFIX}/`)) return null;
  const proxiedPath = pathname.slice(CANVAS_PROXY_PREFIX.length);
  if (proxiedPath !== "/health" && !proxiedPath.startsWith("/api/")) return null;
  const base = canvasServer.trim().replace(/\/+$/, "");
  if (!base) return null;
  return `${base}${proxiedPath}${search}`;
}

async function proxyCanvasRequest(req: Request, target: string): Promise<Response> {
  const headers = new Headers(req.headers);
  headers.delete("host");
  headers.delete("origin");
  headers.delete("referer");
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const body = hasBody ? Buffer.from(await req.arrayBuffer()) : undefined;
  return net.fetch(target, {
    method: req.method,
    headers,
    ...(body !== undefined ? { body } : {}),
  });
}

/** app://sidebar/<path>: the renderer's build in `here`'s ../renderer, plus `/canvas-proxy/*` forwarding. */
export function servePages(here: string, canvasServer = ""): void {
  const root = resolve(here, "../renderer");
  protocol.handle("app", (req) => {
    const url = new URL(req.url);
    if (url.pathname === WIDGET_SANDBOX_PATH) {
      return createWidgetSandboxResponse();
    }
    if (url.pathname.startsWith(`${CANVAS_PROXY_PREFIX}/`)) {
      if (!canvasServer.trim()) return new Response("Canvas server not configured", { status: 503 });
      const target = canvasProxyTarget(url.pathname, url.search, canvasServer);
      if (!target) return new Response("not here", { status: 404 });
      return proxyCanvasRequest(req, target);
    }
    const file = resolve(join(root, decodeURIComponent(url.pathname)));
    if (relative(root, file).startsWith("..")) return new Response("not here", { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
}
