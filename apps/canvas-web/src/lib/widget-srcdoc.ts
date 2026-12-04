import { getCanvasClientDelegates } from "./wasm/client-delegates.ts";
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

function escapeInlineJson(raw: string): string {
  return raw
    .replaceAll("&", "\\u0026")
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

function normalizeStateJson(stateJson: string): string {
  try {
    const parsed: unknown = JSON.parse(stateJson);
    const reserialized = JSON.stringify(parsed);
    return typeof reserialized === "string" ? escapeInlineJson(reserialized) : "{}";
  } catch {
    return "{}";
  }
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
]);

function stripAsciiControlAndSpace(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code > 0x20 && code !== 0x7f) out += raw[i];
  }
  return out;
}

function hasDangerousRestingAttrValue(rawValue: string): boolean {
  const compact = stripAsciiControlAndSpace(rawValue).toLowerCase();
  return (
    compact.startsWith("javascript:") ||
    compact.startsWith("vbscript:") ||
    compact.startsWith("data:text/html") ||
    compact.startsWith("data:image/svg+xml")
  );
}

function sanitizeDomTree(root: ParentNode): void {
  for (const el of [...root.querySelectorAll("*")]) {
    if (BLOCKED_RESTING_TAGS.has(el.tagName.toLowerCase())) {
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

function sanitizeRestingHtmlFallback(rawHtml: string): string {
  let out = rawHtml;
  for (let pass = 0; pass < 16; pass += 1) {
    const next = out
      .replace(
        /<(script|noscript|iframe|object|embed|applet|frame|frameset|svg|math|template|portal|form)\b[^>]*>[\s\S]*?<\/\1>/gi,
        "",
      )
      .replace(
        /<\/?(script|noscript|iframe|object|embed|applet|frame|frameset|meta|base|link|svg|math|template|portal|form)\b[^>]*\/?>/gi,
        "",
      )
      .replace(/\s+(?:on[a-z0-9_-]*|srcdoc|formaction|xmlns(?::[a-z0-9_-]+)?)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
      .replace(/\b(?:javascript|vbscript)\s*:/gi, "blocked:")
      .replace(/\bdata\s*:\s*(?:text\/html|image\/svg\+xml)/gi, "blocked:");
    if (next === out) break;
    out = next;
  }
  return out;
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

function buildWheelForwardSnippet(): string {
  return (
    'var wheelOwner="";var wheelTimer=null;' +
    "function canScrollEl(el,dx,dy){var st=getComputedStyle(el);" +
    "if(dy&&/(auto|scroll|overlay)/.test(st.overflowY)&&el.scrollHeight>el.clientHeight+1){" +
    "if((dy<0&&el.scrollTop>0)||(dy>0&&el.scrollTop+el.clientHeight<el.scrollHeight-1))return true;}" +
    "if(dx&&/(auto|scroll|overlay)/.test(st.overflowX)&&el.scrollWidth>el.clientWidth+1){" +
    "if((dx<0&&el.scrollLeft>0)||(dx>0&&el.scrollLeft+el.clientWidth<el.scrollWidth-1))return true;}return false;}" +
    "function canScrollAncestor(t,dx,dy){var el=t&&t.nodeType===1?t:t&&t.parentElement;while(el){if(canScrollEl(el,dx,dy))return true;el=el.parentElement;}return false;}" +
    'function sendWheel(ev){ev.preventDefault();post({type:"widgetWheel",x:ev.clientX,y:ev.clientY,dx:ev.deltaX,dy:ev.deltaY,mode:ev.deltaMode||0,ctrl:!!ev.ctrlKey,meta:!!ev.metaKey,shift:!!ev.shiftKey});}' +
    "function onWheelFallback(ev){if(ev.defaultPrevented)return;" +
    'if(wheelTimer!==null)clearTimeout(wheelTimer);wheelTimer=setTimeout(function(){wheelOwner="";wheelTimer=null;},150);' +
    "if(ev.ctrlKey||ev.metaKey){sendWheel(ev);return;}" +
    'if(wheelOwner==="widget")return;' +
    'if(wheelOwner===""){if(canScrollAncestor(ev.target,ev.deltaX,ev.deltaY)){wheelOwner="widget";return;}wheelOwner="canvas";}' +
    "sendWheel(ev);}" +
    'function attachWheelFallback(){window.addEventListener("wheel",onWheelFallback,{passive:false});}'
  );
}

function buildPointerForwardSnippet(): string {
  return (
    "var lastPtrMs=0;" +
    'window.addEventListener("pointermove",function(ev){var now=Date.now();if(now-lastPtrMs<33)return;lastPtrMs=now;post({type:"widgetPointer",x:ev.clientX,y:ev.clientY});},{passive:true,capture:true});'
  );
}

function buildRafCapSnippet(maxFps?: number): string {
  if (typeof maxFps !== "number" || !Number.isFinite(maxFps) || maxFps <= 0) return "";
  const initialFps = Math.min(1000, Math.max(1, Math.round(maxFps)));
  return (
    `var origRaf=window.requestAnimationFrame;var origCaf=window.cancelAnimationFrame;` +
    `var capMinGap=Math.max(0,1000/${initialFps}-1.5);var capLast=0;var capNextId=1;var capNativeId=0;var capQ={};var capSize=0;` +
    `function setRafCap(hz){if(typeof hz==="number"&&isFinite(hz)&&hz>0){capMinGap=Math.max(0,1000/hz-1.5);}}` +
    `function capFlush(ts){capNativeId=0;if(capSize===0)return;` +
    `if(capMinGap>0&&capLast>0&&ts-capLast<capMinGap){capNativeId=origRaf.call(window,capFlush);return;}` +
    `capLast=ts;var batch=capQ;capQ={};capSize=0;` +
    `for(var k in batch){if(Object.prototype.hasOwnProperty.call(batch,k)){try{batch[k](ts);}catch(err){setTimeout(function(){throw err;},0);}}}}` +
    `if(typeof origRaf==="function"){` +
    `window.requestAnimationFrame=function(cb){var id=capNextId++;capQ[id]=cb;capSize++;if(capNativeId===0){capNativeId=origRaf.call(window,capFlush);}return id;};` +
    `window.cancelAnimationFrame=function(id){if(Object.prototype.hasOwnProperty.call(capQ,id)){delete capQ[id];capSize--;if(capSize===0&&capNativeId!==0&&typeof origCaf==="function"){origCaf.call(window,capNativeId);capNativeId=0;}}};}`
  );
}

function buildBootstrapScript(args: BuildWidgetSrcdocArgs): string {
  const safeId = escapeInlineJson(JSON.stringify(args.widgetId));
  const safeState = normalizeStateJson(args.stateJson);
  const rafCap = buildRafCapSnippet(args.maxFps);
  const canvasShim = args.shimCanvasCaptureScale ? buildCanvasCaptureScaleShimSnippet() : "";
  const rafReady = rafCap ? "origRaf" : "requestAnimationFrame";
  const frameRateHandler = rafCap
    ? 'if(ev.data.type==="widgetFrameRate"&&ev.source===window.parent){setRafCap(ev.data.maxFps);return;}'
    : "";
  return (
    `<script>(function(){var bootFailed=false;var stateListeners=[];window.__WIDGET_ID__=${safeId};window.__WIDGET_STATE__=${safeState};` +
    'function post(p){try{window.parent.postMessage(p,"*");}catch(_e){}}' +
    rafCap +
    canvasShim +
    buildWheelForwardSnippet() +
    buildPointerForwardSnippet() +
    'function applyExternalState(s){window.__WIDGET_STATE__=s;for(var i=0;i<stateListeners.length;i++){try{stateListeners[i](s);}catch(_e){}}try{window.dispatchEvent(new CustomEvent("widgetStateUpdate",{detail:s}));}catch(_e){}}' +
    'window.widgetBridge={setState:function(s,sum){post({type:"widgetState",state:s,summary:sum});},onStateUpdate:function(fn){if(typeof fn==="function"){stateListeners.push(fn);}},reportSnapshot:function(u){post({type:"snapshot",dataUrl:u});},reportError:function(m){bootFailed=true;post({type:"error",message:String(m||"Widget error")});}};' +
    'window.addEventListener("error",function(ev){bootFailed=true;post({type:"error",message:(ev&&ev.message)||"Widget script error"});});' +
    'window.addEventListener("unhandledrejection",function(ev){bootFailed=true;var r=ev&&ev.reason;post({type:"error",message:r?String(r.message||r):"Unhandled rejection"});});' +
    `window.addEventListener("message",function(ev){if(!ev||!ev.data)return;${frameRateHandler}if(ev.data.type==="widgetStateUpdate"&&ev.source===window.parent){applyExternalState(ev.data.state);return;}if(ev.data.type!=="captureSnapshot")return;var svg=document.querySelector("svg");if(svg&&typeof XMLSerializer!=="undefined"){var xml=new XMLSerializer().serializeToString(svg);if(xml.toLowerCase().indexOf("<script")===-1){post({type:"snapshot",dataUrl:"data:image/svg+xml;charset=utf-8,"+encodeURIComponent(xml)});}}});` +
    `function notifyReady(){setTimeout(attachWheelFallback,0);if(bootFailed)return;var sent=false;function emit(){if(sent||bootFailed)return;sent=true;post({type:"ready"});}if(typeof ${rafReady}==="function"&&document.visibilityState!=="hidden"){${rafReady}(function(){${rafReady}(emit);});setTimeout(emit,250);}else{setTimeout(emit,0);}}` +
    'if(document.readyState==="loading"){window.addEventListener("DOMContentLoaded",notifyReady);}else{notifyReady();}' +
    "})();</script>"
  );
}

/** Build an offline-safe, CSP-locked HTML5 `srcdoc` document for a single sandboxed interactive widget. */
export function buildWidgetSrcdoc(args: BuildWidgetSrcdocArgs): string {
  const wasmBuild = getCanvasClientDelegates().buildWidgetSrcdocJson;
  if (wasmBuild) {
    const out = wasmBuild(
      JSON.stringify({
        host: "web",
        widget_id: args.widgetId,
        title: args.title ?? null,
        html: args.html,
        state_json: args.stateJson,
        is_dark: args.isDark ?? null,
        max_fps: args.maxFps ?? null,
        extra_bootstrap_js: args.shimCanvasCaptureScale ? buildCanvasCaptureScaleShimSnippet() : null,
      }),
    );
    if (out.length > 0) return out;
  }
  const titleText = escapeHtml(nonEmptyOr(args.title, "Widget"));
  const bodyHtml = args.html.trim().length > 0 ? args.html : `<div class="empty">${titleText}</div>`;
  const bootstrap = buildBootstrapScript(args);
  const themeAttr = args.isDark === undefined ? "" : ` data-theme="${args.isDark ? "dark" : "light"}"`;
  return `<!doctype html><html lang="en"${themeAttr}><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${WIDGET_CSP}"><title>${titleText}</title><style>${WIDGET_THEME_CSS}</style>${bootstrap}</head><body>${bodyHtml}</body></html>`;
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
