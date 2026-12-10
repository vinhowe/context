//! Canonical sandboxed widget HTML `srcdoc` builder, CSP policy, inline JSON escaping,
//! and untrusted `postMessage` / `WKScriptMessage` validation shared by Web & iPad.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Strict Content-Security-Policy for interactive sandboxed widgets (parity across Web & iPad).
pub const WIDGET_CSP: &str = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none';";

/// Scriptless Content-Security-Policy for resting HTML-in-Canvas widget snapshots.
pub const WIDGET_RESTING_CSP: &str = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none';";

/// Hard upper bound (256 KiB UTF-8) on persisted widget `state_json` payloads.
pub const MAX_WIDGET_STATE_BYTES: usize = 256 * 1024;

/// Maximum Unicode scalar characters retained for widget runtime error strings.
pub const MAX_WIDGET_ERROR_CHARS: usize = 240;

const WIDGET_THEME_CSS: &str = ":root{color-scheme:light dark;--ctx-bg:oklch(0.985 0 0);--ctx-surface:oklch(1 0 0);--ctx-fg:oklch(0.205 0 0);--ctx-muted:oklch(0.556 0 0);--ctx-border:oklch(0.922 0 0);--ctx-accent:oklch(0.546 0.215 262.88)}@media(prefers-color-scheme:dark){:root{--ctx-bg:oklch(0.145 0 0);--ctx-surface:oklch(0.205 0 0);--ctx-fg:oklch(0.985 0 0);--ctx-muted:oklch(0.708 0 0);--ctx-border:oklch(0.32 0 0);--ctx-accent:oklch(0.68 0.18 262.88)}}html[data-theme=\"light\"]{color-scheme:light;--ctx-bg:oklch(0.985 0 0);--ctx-surface:oklch(1 0 0);--ctx-fg:oklch(0.205 0 0);--ctx-muted:oklch(0.556 0 0);--ctx-border:oklch(0.922 0 0);--ctx-accent:oklch(0.546 0.215 262.88)}html[data-theme=\"dark\"]{color-scheme:dark;--ctx-bg:oklch(0.145 0 0);--ctx-surface:oklch(0.205 0 0);--ctx-fg:oklch(0.985 0 0);--ctx-muted:oklch(0.708 0 0);--ctx-border:oklch(0.32 0 0);--ctx-accent:oklch(0.68 0.18 262.88)}*,*::before,*::after{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;touch-action:pan-x pan-y;font-family:system-ui,-apple-system,sans-serif;background:var(--ctx-surface);color:var(--ctx-fg)}.empty{display:flex;align-items:center;justify-content:center;width:100%;height:100%;font-size:13px;color:var(--ctx-muted)}";

const WEB_WHEEL_SNIPPET: &str = "var wheelOwner=\"\";var wheelTimer=null;function canScrollEl(el,dx,dy){var st=getComputedStyle(el);if(dy&&/(auto|scroll|overlay)/.test(st.overflowY)&&el.scrollHeight>el.clientHeight+1){if((dy<0&&el.scrollTop>0)||(dy>0&&el.scrollTop+el.clientHeight<el.scrollHeight-1))return true;}if(dx&&/(auto|scroll|overlay)/.test(st.overflowX)&&el.scrollWidth>el.clientWidth+1){if((dx<0&&el.scrollLeft>0)||(dx>0&&el.scrollLeft+el.clientWidth<el.scrollWidth-1))return true;}return false;}function canScrollAncestor(t,dx,dy){var el=t&&t.nodeType===1?t:t&&t.parentElement;while(el){if(canScrollEl(el,dx,dy))return true;el=el.parentElement;}return false;}function sendWheel(ev){ev.preventDefault();post({type:\"widgetWheel\",x:ev.clientX,y:ev.clientY,dx:ev.deltaX,dy:ev.deltaY,mode:ev.deltaMode||0,ctrl:!!ev.ctrlKey,meta:!!ev.metaKey,shift:!!ev.shiftKey});}function onWheelFallback(ev){if(ev.defaultPrevented)return;if(wheelTimer!==null)clearTimeout(wheelTimer);wheelTimer=setTimeout(function(){wheelOwner=\"\";wheelTimer=null;},150);if(ev.ctrlKey||ev.metaKey){sendWheel(ev);return;}if(wheelOwner===\"widget\")return;if(wheelOwner===\"\"){if(canScrollAncestor(ev.target,ev.deltaX,ev.deltaY)){wheelOwner=\"widget\";return;}wheelOwner=\"canvas\";}sendWheel(ev);}function preventPinch(ev){ev.preventDefault();}function preventMultiTouch(ev){if(ev.touches&&ev.touches.length>1)ev.preventDefault();}function attachWheelFallback(){var cap={passive:false,capture:true};window.addEventListener(\"wheel\",onWheelFallback,{passive:false});document.addEventListener(\"gesturestart\",preventPinch,cap);document.addEventListener(\"gesturechange\",preventPinch,cap);document.addEventListener(\"gestureend\",preventPinch,cap);document.addEventListener(\"touchstart\",preventMultiTouch,cap);document.addEventListener(\"touchmove\",preventMultiTouch,cap);}";

const WEB_POINTER_SNIPPET: &str = "var lastPtrMs=0;window.addEventListener(\"pointermove\",function(ev){var now=Date.now();if(now-lastPtrMs<33)return;lastPtrMs=now;post({type:\"widgetPointer\",x:ev.clientX,y:ev.clientY});},{passive:true,capture:true});";

/// Input payload for `build_widget_srcdoc_json`.
#[derive(Debug, Deserialize)]
pub struct WidgetSrcdocSpec {
    #[serde(default = "default_host")]
    pub host: String,
    pub widget_id: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub html: Option<String>,
    #[serde(default)]
    pub state_json: String,
    #[serde(default)]
    pub is_dark: Option<bool>,
    #[serde(default)]
    pub max_fps: Option<f64>,
    #[serde(default)]
    pub extra_bootstrap_js: Option<String>,
}

fn default_host() -> String {
    "web".to_owned()
}

/// Escape HTML special characters (`&`, `<`, `>`, `"`, `'`).
#[must_use]
pub fn escape_html(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

/// Escape JSON text for safe embedding inside an inline `<script>` tag.
#[must_use]
pub fn escape_inline_json(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("\\u0026"),
            '<' => out.push_str("\\u003c"),
            '>' => out.push_str("\\u003e"),
            '\u{2028}' => out.push_str("\\u2028"),
            '\u{2029}' => out.push_str("\\u2029"),
            _ => out.push(ch),
        }
    }
    out
}

/// Validate that `raw` is valid JSON within `MAX_WIDGET_STATE_BYTES` (256 KiB UTF-8).
#[must_use]
pub fn validate_widget_state_json(raw: &str) -> Option<String> {
    if raw.len() > MAX_WIDGET_STATE_BYTES {
        return None;
    }
    serde_json::from_str::<Value>(raw).ok()?;
    Some(raw.to_owned())
}

/// Validate `raw` as JSON and escape it for safe inline JS evaluation (`window.__widgetApplyStateUpdate(...)`).
#[must_use]
pub fn escape_valid_inline_state_json(raw: &str) -> Option<String> {
    if raw.len() > MAX_WIDGET_STATE_BYTES {
        return None;
    }
    serde_json::from_str::<Value>(raw).ok()?;
    Some(escape_inline_json(raw))
}

fn normalize_inline_state(raw: &str) -> String {
    let Ok(val) = serde_json::from_str::<Value>(raw) else {
        return "{}".to_owned();
    };
    serde_json::to_string(&val).map_or_else(|_| "{}".to_owned(), |s| escape_inline_json(&s))
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "clamped positive FPS fits u32"
)]
fn build_raf_cap_snippet(max_fps: Option<f64>) -> String {
    let Some(fps) = max_fps.filter(|v| v.is_finite() && *v > 0.0) else {
        return String::new();
    };
    let hz = fps.round().clamp(1.0, 1000.0) as u32;
    format!(
        "var origRaf=window.requestAnimationFrame;var origCaf=window.cancelAnimationFrame;\
var capMinGap=Math.max(0,1000/{hz}-1.5);var capLast=0;var capNextId=1;var capNativeId=0;var capQ={{}};var capSize=0;\
function setRafCap(hz){{if(typeof hz===\"number\"&&isFinite(hz)&&hz>0){{capMinGap=Math.max(0,1000/hz-1.5);}}}}\
function capFlush(ts){{capNativeId=0;if(capSize===0)return;\
if(capMinGap>0&&capLast>0&&ts-capLast<capMinGap){{capNativeId=origRaf.call(window,capFlush);return;}}\
capLast=ts;var batch=capQ;capQ={{}};capSize=0;\
for(var k in batch){{if(Object.prototype.hasOwnProperty.call(batch,k)){{try{{batch[k](ts);}}catch(err){{setTimeout(function(){{throw err;}},0);}}}}}}}}\
if(typeof origRaf===\"function\"){{\
window.requestAnimationFrame=function(cb){{var id=capNextId++;capQ[id]=cb;capSize++;if(capNativeId===0){{capNativeId=origRaf.call(window,capFlush);}}return id;}};\
window.cancelAnimationFrame=function(id){{if(Object.prototype.hasOwnProperty.call(capQ,id)){{delete capQ[id];capSize--;if(capSize===0&&capNativeId!==0&&typeof origCaf===\"function\"){{origCaf.call(window,capNativeId);capNativeId=0;}}}}}};}}"
    )
}

fn build_ipad_bootstrap(safe_id: &str, safe_state: &str) -> String {
    format!(
        "<script>(function(){{var bootFailed=false;var stateListeners=[];\
window.__WIDGET_ID__={safe_id};window.__WIDGET_STATE__={safe_state};\
function post(p){{try{{if(window.webkit&&window.webkit.messageHandlers&&window.webkit.messageHandlers.widgetBridge){{window.webkit.messageHandlers.widgetBridge.postMessage(p);}}}}catch(_e){{}}}}\
window.__widgetApplyStateUpdate=function(s){{window.__WIDGET_STATE__=s;for(var i=0;i<stateListeners.length;i++){{try{{stateListeners[i](s);}}catch(_e){{}}}}try{{window.dispatchEvent(new CustomEvent(\"widgetStateUpdate\",{{detail:s}}));}}catch(_e){{}}try{{window.postMessage({{type:\"widgetStateUpdate\",state:s}},\"*\");}}catch(_e){{}}}};\
window.widgetBridge={{setState:function(s,sum){{post({{type:\"widgetState\",state:s,summary:sum}});}},onStateUpdate:function(fn){{if(typeof fn===\"function\"){{stateListeners.push(fn);}}}},reportSnapshot:function(u){{post({{type:\"snapshot\",dataUrl:u}});}},reportError:function(m){{bootFailed=true;post({{type:\"error\",message:String(m||\"Widget error\")}});}}}};\
window.addEventListener(\"error\",function(ev){{bootFailed=true;post({{type:\"error\",message:(ev&&ev.message)||\"Widget script error\"}});}});\
window.addEventListener(\"unhandledrejection\",function(ev){{bootFailed=true;var r=ev&&ev.reason;post({{type:\"error\",message:r?String(r.message||r):\"Unhandled rejection\"}});}});\
window.addEventListener(\"DOMContentLoaded\",function(){{if(!bootFailed){{post({{type:\"ready\"}});}}}});\
}})();</script>"
    )
}

fn build_web_bootstrap(
    safe_id: &str,
    safe_state: &str,
    max_fps: Option<f64>,
    extra_bootstrap_js: Option<&str>,
) -> String {
    let raf_cap = build_raf_cap_snippet(max_fps);
    let extra_js = extra_bootstrap_js.unwrap_or("");
    let raf_ready = if raf_cap.is_empty() {
        "requestAnimationFrame"
    } else {
        "origRaf"
    };
    let frame_rate_handler = if raf_cap.is_empty() {
        ""
    } else {
        "if(ev.data.type===\"widgetFrameRate\"&&ev.source===window.parent){setRafCap(ev.data.maxFps);return;}"
    };
    format!(
        "<script>(function(){{var bootFailed=false;var stateListeners=[];\
window.__WIDGET_ID__={safe_id};window.__WIDGET_STATE__={safe_state};\
function post(p){{try{{window.parent.postMessage(p,\"*\");}}catch(_e){{}}}}\
{raf_cap}{extra_js}{WEB_WHEEL_SNIPPET}{WEB_POINTER_SNIPPET}\
function applyExternalState(s){{window.__WIDGET_STATE__=s;for(var i=0;i<stateListeners.length;i++){{try{{stateListeners[i](s);}}catch(_e){{}}}}try{{window.dispatchEvent(new CustomEvent(\"widgetStateUpdate\",{{detail:s}}));}}catch(_e){{}}}}\
window.widgetBridge={{setState:function(s,sum){{post({{type:\"widgetState\",state:s,summary:sum}});}},onStateUpdate:function(fn){{if(typeof fn===\"function\"){{stateListeners.push(fn);}}}},reportSnapshot:function(u){{post({{type:\"snapshot\",dataUrl:u}});}},reportError:function(m){{bootFailed=true;post({{type:\"error\",message:String(m||\"Widget error\")}});}}}};\
window.addEventListener(\"error\",function(ev){{bootFailed=true;post({{type:\"error\",message:(ev&&ev.message)||\"Widget script error\"}});}});\
window.addEventListener(\"unhandledrejection\",function(ev){{bootFailed=true;var r=ev&&ev.reason;post({{type:\"error\",message:r?String(r.message||r):\"Unhandled rejection\"}});}});\
window.addEventListener(\"message\",function(ev){{if(!ev||!ev.data)return;{frame_rate_handler}if(ev.data.type===\"widgetStateUpdate\"&&ev.source===window.parent){{applyExternalState(ev.data.state);return;}}if(ev.data.type!==\"captureSnapshot\")return;var svg=document.querySelector(\"svg\");if(svg&&typeof XMLSerializer!==\"undefined\"){{var xml=new XMLSerializer().serializeToString(svg);if(xml.toLowerCase().indexOf(\"<script\")===-1){{post({{type:\"snapshot\",dataUrl:\"data:image/svg+xml;charset=utf-8,\"+encodeURIComponent(xml)}});}}}}}});\
function notifyReady(){{setTimeout(attachWheelFallback,0);if(bootFailed)return;var sent=false;function emit(){{if(sent||bootFailed)return;sent=true;post({{type:\"ready\"}});}}if(typeof {raf_ready}===\"function\"&&document.visibilityState!==\"hidden\"){{{raf_ready}(function(){{{raf_ready}(emit);}});setTimeout(emit,250);}}else{{setTimeout(emit,0);}}}}\
if(document.readyState===\"loading\"){{window.addEventListener(\"DOMContentLoaded\",notifyReady);}}else{{notifyReady();}}\
}})();</script>"
    )
}

/// Build an offline-safe, CSP-locked HTML5 `srcdoc` document for a sandboxed interactive widget.
#[must_use]
pub fn build_widget_srcdoc(spec: &WidgetSrcdocSpec) -> String {
    let title_raw = spec
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Widget");
    let title_text = escape_html(title_raw);
    let body_html = spec
        .html
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map_or_else(
            || format!("<div class=\"empty\">{title_text}</div>"),
            str::to_owned,
        );
    let safe_id = escape_inline_json(
        &serde_json::to_string(&spec.widget_id).unwrap_or_else(|_| "\"\"".to_owned()),
    );
    let safe_state = normalize_inline_state(&spec.state_json);
    let bootstrap = if spec.host == "ipad" {
        build_ipad_bootstrap(&safe_id, &safe_state)
    } else {
        build_web_bootstrap(
            &safe_id,
            &safe_state,
            spec.max_fps,
            spec.extra_bootstrap_js.as_deref(),
        )
    };
    let theme_attr = match spec.is_dark {
        Some(true) => " data-theme=\"dark\"",
        Some(false) => " data-theme=\"light\"",
        None => "",
    };
    format!(
        "<!doctype html><html lang=\"en\"{theme_attr}><head><meta charset=\"utf-8\">\
<meta http-equiv=\"Content-Security-Policy\" content=\"{WIDGET_CSP}\">\
<title>{title_text}</title><style>{WIDGET_THEME_CSS}</style>{bootstrap}\
</head><body>{body_html}</body></html>"
    )
}

#[derive(Debug, Serialize)]
#[serde(tag = "type")]
enum NormalizedWidgetPostMessage {
    #[serde(rename = "ready")]
    Ready,
    #[serde(rename = "widgetState")]
    WidgetState {
        #[serde(rename = "stateJson")]
        state_json: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        summary: Option<String>,
    },
    #[serde(rename = "snapshot")]
    Snapshot {
        #[serde(rename = "dataUrl")]
        data_url: String,
    },
    #[serde(rename = "error")]
    Error { message: String },
}

fn extract_post_message_state(obj: &serde_json::Map<String, Value>) -> Option<String> {
    if let Some(raw_json) = obj.get("stateJson").and_then(Value::as_str) {
        return validate_widget_state_json(raw_json);
    }
    let state_val = obj.get("state")?;
    let encoded = serde_json::to_string(state_val).ok()?;
    (encoded.len() <= MAX_WIDGET_STATE_BYTES).then_some(encoded)
}

/// Validate and normalize an untrusted `postMessage` / `WKScriptMessage` JSON payload.
/// Returns normalized JSON or `"null"` when rejected.
#[must_use]
pub fn parse_widget_post_message_json(raw_json: &str) -> String {
    let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(raw_json) else {
        return "null".to_owned();
    };
    let Some(kind) = obj.get("type").and_then(Value::as_str) else {
        return "null".to_owned();
    };
    let normalized = match kind {
        "ready" => NormalizedWidgetPostMessage::Ready,
        "widgetState" | "state" => {
            let Some(state_json) = extract_post_message_state(&obj) else {
                return "null".to_owned();
            };
            let summary = obj
                .get("summary")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned);
            NormalizedWidgetPostMessage::WidgetState {
                state_json,
                summary,
            }
        }
        "snapshot" => {
            let Some(url) = obj.get("dataUrl").and_then(Value::as_str) else {
                return "null".to_owned();
            };
            if !canvas_schema::is_safe_widget_snapshot_url(url) {
                return "null".to_owned();
            }
            NormalizedWidgetPostMessage::Snapshot {
                data_url: url.to_owned(),
            }
        }
        "error" => {
            let trimmed = obj
                .get("message")
                .and_then(Value::as_str)
                .map_or("", str::trim);
            let message = if trimmed.is_empty() {
                "Widget runtime error".to_owned()
            } else {
                trimmed.chars().take(MAX_WIDGET_ERROR_CHARS).collect()
            };
            NormalizedWidgetPostMessage::Error { message }
        }
        _ => return "null".to_owned(),
    };
    serde_json::to_string(&normalized).unwrap_or_else(|_| "null".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_html_and_inline_json_breakers() {
        assert_eq!(
            escape_html("<script>\"a\" & 'b'</script>"),
            "&lt;script&gt;&quot;a&quot; &amp; &#39;b&#39;&lt;/script&gt;"
        );
        assert_eq!(
            escape_inline_json("{\"x\":\"</script>&\u{2028}\u{2029}\"}"),
            "{\"x\":\"\\u003c/script\\u003e\\u0026\\u2028\\u2029\"}"
        );
    }

    #[test]
    fn enforces_256kib_state_cap_and_valid_json() {
        assert_eq!(
            validate_widget_state_json(r#"{"count":3}"#),
            Some(r#"{"count":3}"#.to_owned())
        );
        assert_eq!(validate_widget_state_json("{bad"), None);
        let at_limit = format!("\"{}\"", "a".repeat(MAX_WIDGET_STATE_BYTES - 2));
        assert_eq!(at_limit.len(), MAX_WIDGET_STATE_BYTES);
        assert!(validate_widget_state_json(&at_limit).is_some());
        let over_limit = format!("\"{}\"", "a".repeat(MAX_WIDGET_STATE_BYTES - 1));
        assert!(validate_widget_state_json(&over_limit).is_none());
    }

    #[test]
    fn builds_csp_locked_srcdoc_for_ipad_and_web() {
        let ipad_spec: WidgetSrcdocSpec = serde_json::from_str(
            r#"{"host":"ipad","widget_id":"w-1","title":"<b>Demo</b>","html":"<p>ok</p>","state_json":"{\"a\":\"</script>\"}"}"#,
        )
        .unwrap();
        let ipad_doc = build_widget_srcdoc(&ipad_spec);
        assert!(ipad_doc.contains(WIDGET_CSP));
        assert!(ipad_doc.contains("<title>&lt;b&gt;Demo&lt;/b&gt;</title>"));
        assert!(ipad_doc.contains("webkit.messageHandlers.widgetBridge"));
        assert!(ipad_doc.contains("\\u003c/script\\u003e"));
        assert!(!ipad_doc.contains("</script>\""));

        let web_spec: WidgetSrcdocSpec = serde_json::from_str(
            r#"{"host":"web","widget_id":"w-2","title":"Chart","html":"<div>hi</div>","state_json":"{}","is_dark":true,"max_fps":60}"#,
        )
        .unwrap();
        let web_doc = build_widget_srcdoc(&web_spec);
        assert!(web_doc.contains("data-theme=\"dark\""));
        assert!(web_doc.contains("window.parent.postMessage"));
        assert!(web_doc.contains("widgetFrameRate"));
        assert!(web_doc.contains("widgetPointer"));
        assert!(web_doc.contains("widgetWheel"));
    }

    #[test]
    fn validates_untrusted_post_messages_consistently() {
        assert_eq!(
            parse_widget_post_message_json(r#"{"type":"ready"}"#),
            r#"{"type":"ready"}"#
        );
        assert_eq!(
            parse_widget_post_message_json(
                r#"{"type":"state","state":{"n":7},"summary":"  ok  "}"#
            ),
            r#"{"type":"widgetState","stateJson":"{\"n\":7}","summary":"ok"}"#
        );
        assert_eq!(
            parse_widget_post_message_json(
                r#"{"type":"snapshot","dataUrl":"data:text/html,<script>alert(1)</script>"}"#
            ),
            "null"
        );
        assert_eq!(
            parse_widget_post_message_json(
                r#"{"type":"snapshot","dataUrl":"data:image/png;base64,iVBORw0KGgo="}"#
            ),
            r#"{"type":"snapshot","dataUrl":"data:image/png;base64,iVBORw0KGgo="}"#
        );
        let long_err = format!(r#"{{"type":"error","message":"{}"}}"#, "e".repeat(300));
        let parsed: Value =
            serde_json::from_str(&parse_widget_post_message_json(&long_err)).unwrap_or(Value::Null);
        assert_eq!(
            parsed
                .get("message")
                .and_then(Value::as_str)
                .map(|s| s.chars().count()),
            Some(MAX_WIDGET_ERROR_CHARS)
        );
    }
}
