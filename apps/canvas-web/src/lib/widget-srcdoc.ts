export const WIDGET_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none';";

interface BuildWidgetSrcdocArgs {
  html: string;
  stateJson: string;
  widgetId: string;
  title?: string | null | undefined;
}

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

function buildBootstrapScript(widgetId: string, stateJson: string): string {
  const safeId = escapeInlineJson(JSON.stringify(widgetId));
  const safeState = normalizeStateJson(stateJson);
  return `<script>(function(){var bootFailed=false;var stateListeners=[];window.__WIDGET_ID__=${safeId};window.__WIDGET_STATE__=${safeState};function post(p){try{window.parent.postMessage(p,"*");}catch(_e){}}function applyExternalState(s){window.__WIDGET_STATE__=s;for(var i=0;i<stateListeners.length;i++){try{stateListeners[i](s);}catch(_e){}}try{window.dispatchEvent(new CustomEvent("widgetStateUpdate",{detail:s}));}catch(_e){}}window.widgetBridge={setState:function(s,sum){post({type:"widgetState",state:s,summary:sum});},onStateUpdate:function(fn){if(typeof fn==="function"){stateListeners.push(fn);}},reportSnapshot:function(u){post({type:"snapshot",dataUrl:u});},reportError:function(m){bootFailed=true;post({type:"error",message:String(m||"Widget error")});}};window.addEventListener("error",function(ev){bootFailed=true;post({type:"error",message:(ev&&ev.message)||"Widget script error"});});window.addEventListener("unhandledrejection",function(ev){bootFailed=true;var r=ev&&ev.reason;post({type:"error",message:r?String(r.message||r):"Unhandled rejection"});});window.addEventListener("message",function(ev){if(!ev||!ev.data)return;if(ev.data.type==="widgetStateUpdate"&&ev.source===window.parent){applyExternalState(ev.data.state);return;}if(ev.data.type!=="captureSnapshot")return;var svg=document.querySelector("svg");if(svg&&typeof XMLSerializer!=="undefined"){var xml=new XMLSerializer().serializeToString(svg);if(xml.toLowerCase().indexOf("<script")===-1){post({type:"snapshot",dataUrl:"data:image/svg+xml;charset=utf-8,"+encodeURIComponent(xml)});}}});window.addEventListener("DOMContentLoaded",function(){if(!bootFailed){post({type:"ready"});}});})();</script>`;
}

/** Build an offline-safe, CSP-locked HTML5 `srcdoc` document for a single sandboxed widget. */
export function buildWidgetSrcdoc(args: BuildWidgetSrcdocArgs): string {
  const titleText = escapeHtml(nonEmptyOr(args.title, "Widget"));
  const bodyHtml = args.html.trim().length > 0 ? args.html : `<div class="empty">${titleText}</div>`;
  const bootstrap = buildBootstrapScript(args.widgetId, args.stateJson);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${WIDGET_CSP}"><title>${titleText}</title><style>*,*::before,*::after{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;font-family:system-ui,-apple-system,sans-serif;background:#fff;color:#18181b}.empty{display:flex;align-items:center;justify-content:center;width:100%;height:100%;font-size:13px;color:#71717a}@media(prefers-color-scheme:dark){html,body{background:#18181b;color:#f4f4f5}.empty{color:#a1a1aa}}</style>${bootstrap}</head><body>${bodyHtml}</body></html>`;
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

/** Synthesize a deterministic, script-free SVG data-URL snapshot when a widget deactivates. */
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
