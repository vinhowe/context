import SwiftUI
import UIKit
import WebKit

private let widgetCsp =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none';"
private let maxSnapshotBytes = 512 * 1024

@MainActor
private final class WidgetSnapshotImageCache {
  static let shared = WidgetSnapshotImageCache()
  private var images: [String: UIImage] = [:]

  func image(for dataUrl: String?) -> UIImage? {
    guard let url = dataUrl, url.utf8.count <= maxSnapshotBytes, let comma = url.firstIndex(of: ",") else {
      return nil
    }
    let header = url[..<comma].lowercased()
    guard header == "data:image/png;base64" || header == "data:image/jpeg;base64" || header == "data:image/webp;base64" else {
      return nil
    }
    if let cached = images[url] {
      return cached
    }
    let b64 = String(url[url.index(after: comma)...])
    guard let data = Data(base64Encoded: b64), let img = UIImage(data: data) else {
      return nil
    }
    if images.count >= 64 {
      images.removeAll(keepingCapacity: true)
    }
    images[url] = img
    return img
  }
}

private func hexNibble(_ byte: UInt8) -> UInt8? {
  switch byte {
  case 0x30...0x39: return byte - 0x30
  case 0x61...0x66: return byte - 0x61 + 10
  case 0x41...0x46: return byte - 0x41 + 10
  default: return nil
  }
}

private func percentDecodeLossy(_ input: String) -> String {
  let bytes = Array(input.utf8)
  var out: [UInt8] = []
  out.reserveCapacity(bytes.count)
  var idx = 0
  while idx < bytes.count {
    if bytes[idx] == 0x25, idx + 2 < bytes.count,
       let d1 = hexNibble(bytes[idx + 1]),
       let d2 = hexNibble(bytes[idx + 2])
    {
      out.append((d1 << 4) | d2)
      idx += 3
    } else {
      out.append(bytes[idx])
      idx += 1
    }
  }
  return String(decoding: out, as: UTF8.self)
}

private func isSafeSvgFragment(_ lower: String) -> Bool {
  let blocked = [
    "<script",
    "<foreignobject",
    "<iframe",
    "<object",
    "<embed",
    "<use",
    "<set",
    "<animate",
    "&#",
    "javascript:",
    "vbscript:",
    "data:text/html",
    "text/html",
  ]
  if blocked.contains(where: { lower.contains($0) }) {
    return false
  }
  return lower.range(of: "(?:^|[^a-z0-9_-])on[a-z]+\\s*=", options: .regularExpression) == nil
}

private func isSafeInlineSvgHeader(_ headerLower: String) -> Bool {
  let parts = headerLower.split(separator: ";", omittingEmptySubsequences: false).map {
    $0.trimmingCharacters(in: .whitespacesAndNewlines)
  }
  guard parts.first == "data:image/svg+xml" else { return false }
  return parts.dropFirst().allSatisfy { param in
    !param.contains("base64") && (param == "charset=utf-8" || param == "utf8")
  }
}

private func isSafeSnapshotDataUrl(_ url: String) -> Bool {
  guard !url.isEmpty, url.utf8.count <= maxSnapshotBytes, let comma = url.firstIndex(of: ",") else {
    return false
  }
  let headerLower = url[..<comma].lowercased()
  let payload = String(url[url.index(after: comma)...])
  guard !payload.isEmpty else { return false }
  if headerLower == "data:image/png;base64"
    || headerLower == "data:image/jpeg;base64"
    || headerLower == "data:image/webp;base64"
  {
    return payload.unicodeScalars.allSatisfy {
      ($0.value >= 65 && $0.value <= 90)
        || ($0.value >= 97 && $0.value <= 122)
        || ($0.value >= 48 && $0.value <= 57)
        || $0 == "+"
        || $0 == "/"
        || $0 == "="
    }
  }
  guard isSafeInlineSvgHeader(headerLower) else { return false }
  if !isSafeSvgFragment(payload.lowercased()) {
    return false
  }
  var cur = payload
  for _ in 0..<3 {
    let next = percentDecodeLossy(cur)
    if next == cur { break }
    if !isSafeSvgFragment(next.lowercased()) {
      return false
    }
    cur = next
  }
  return true
}

private func escapeHtml(_ raw: String) -> String {
  raw
    .replacingOccurrences(of: "&", with: "&amp;")
    .replacingOccurrences(of: "<", with: "&lt;")
    .replacingOccurrences(of: ">", with: "&gt;")
    .replacingOccurrences(of: "\"", with: "&quot;")
    .replacingOccurrences(of: "'", with: "&#39;")
}

private func escapeInlineJson(_ raw: String) -> String {
  raw
    .replacingOccurrences(of: "&", with: "\\u0026")
    .replacingOccurrences(of: "<", with: "\\u003c")
    .replacingOccurrences(of: ">", with: "\\u003e")
    .replacingOccurrences(of: "\u{2028}", with: "\\u2028")
    .replacingOccurrences(of: "\u{2029}", with: "\\u2029")
}

private func buildWidgetSrcdoc(widget: CanvasRenderedWidget) -> String {
  let titleText = escapeHtml(widget.title?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? widget.bundle_id)
  let bodyHtml = (widget.html?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty) ?? "<div class=\"empty\">\(titleText)</div>"
  let safeIdData = (try? JSONSerialization.data(withJSONObject: [widget.node_id])) ?? Data("[\"\"]".utf8)
  let safeIdArray = String(data: safeIdData, encoding: .utf8) ?? "[\"\"]"
  let normalizedState: String
  if let stateData = widget.state_json.data(using: .utf8),
     (try? JSONSerialization.jsonObject(with: stateData)) != nil
  {
    normalizedState = escapeInlineJson(widget.state_json)
  } else {
    normalizedState = "{}"
  }

  let script = """
  <script>
  (function(){
    var bootFailed=false;
    var stateListeners=[];
    window.__WIDGET_ID__=\(escapeInlineJson(safeIdArray))[0];
    window.__WIDGET_STATE__=\(normalizedState);
    function post(p){
      try{
        if(window.webkit&&window.webkit.messageHandlers&&window.webkit.messageHandlers.widgetBridge){
          window.webkit.messageHandlers.widgetBridge.postMessage(p);
        }
      }catch(_e){}
    }
    window.__widgetApplyStateUpdate=function(s){
      window.__WIDGET_STATE__=s;
      for(var i=0;i<stateListeners.length;i++){try{stateListeners[i](s);}catch(_e){}}
      try{window.dispatchEvent(new CustomEvent("widgetStateUpdate",{detail:s}));}catch(_e){}
      try{window.postMessage({type:"widgetStateUpdate",state:s},"*");}catch(_e){}
    };
    window.widgetBridge={
      setState:function(s,sum){post({type:"widgetState",state:s,summary:sum});},
      onStateUpdate:function(fn){if(typeof fn==="function"){stateListeners.push(fn);}},
      reportSnapshot:function(u){post({type:"snapshot",dataUrl:u});},
      reportError:function(m){bootFailed=true;post({type:"error",message:String(m||"Widget error")});}
    };
    window.addEventListener("error",function(ev){
      bootFailed=true;
      post({type:"error",message:(ev&&ev.message)||"Widget script error"});
    });
    window.addEventListener("unhandledrejection",function(ev){
      bootFailed=true;
      var r=ev&&ev.reason;
      post({type:"error",message:r?String(r.message||r):"Unhandled rejection"});
    });
    window.addEventListener("DOMContentLoaded",function(){
      if(!bootFailed){post({type:"ready"});}
    });
  })();
  </script>
  """

  return """
  <!doctype html>
  <html lang="en">
  <head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="\(widgetCsp)">
  <title>\(titleText)</title>
  <style>
  *,*::before,*::after{box-sizing:border-box}
  html,body{margin:0;width:100%;height:100%;overflow:hidden;font-family:-apple-system,system-ui,sans-serif;background:#fff;color:#18181b}
  .empty{display:flex;align-items:center;justify-content:center;width:100%;height:100%;font-size:13px;color:#71717a}
  @media(prefers-color-scheme:dark){html,body{background:#18181b;color:#f4f4f5}.empty{color:#a1a1aa}}
  </style>
  \(script)
  </head>
  <body>\(bodyHtml)</body>
  </html>
  """
}

private extension String {
  var nilIfEmpty: String? {
    isEmpty ? nil : self
  }
}

private func summarizeWidgetState(_ stateJson: String) -> String {
  guard let data = stateJson.data(using: .utf8),
        let obj = try? JSONSerialization.jsonObject(with: data)
  else {
    return ""
  }
  if let str = obj as? String {
    return String(str.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
  }
  guard let dict = obj as? [String: Any], !dict.isEmpty else { return "" }
  var parts: [String] = []
  for key in dict.keys.sorted().prefix(3) {
    let val = dict[key]
    if let s = val as? String {
      parts.append("\(key)=\(s)")
    } else if let n = val as? NSNumber {
      parts.append("\(key)=\(n)")
    } else {
      parts.append(key)
    }
  }
  return String(parts.joined(separator: ", ").prefix(80))
}

/// Renders at-rest widget previews/snapshots/§7.3 fallbacks and mounts the single pooled `WKWebView` when active.
struct WidgetOverlayView: View {
  let bridge: CanvasEngineBridge

  var body: some View {
    ZStack(alignment: .topLeading) {
      ForEach(bridge.renderedWidgets) { widget in
        let isActive = bridge.activeWidget?.node_id == widget.node_id && widget.is_interacting
        let z = max(widget.zoom, 0.01)
        let cornerR = 12.0 * z

        Group {
          if isActive {
            activeWidgetFrame(widget: widget, cornerRadius: cornerR)
          } else if let error = widget.error_message, !error.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            fallbackCard(widget: widget, error: error, cornerRadius: cornerR)
              .allowsHitTesting(false)
              .accessibilityHidden(true)
          } else if let snapImg = WidgetSnapshotImageCache.shared.image(for: widget.snapshot_data_url) {
            Image(uiImage: snapImg)
              .resizable()
              .aspectRatio(contentMode: .fit)
              .frame(width: widget.screen_width, height: widget.screen_height)
              .background(Color(uiColor: .secondarySystemBackground))
              .clipShape(RoundedRectangle(cornerRadius: cornerR, style: .continuous))
              .overlay(
                RoundedRectangle(cornerRadius: cornerR, style: .continuous)
                  .strokeBorder(Color.primary.opacity(0.16), lineWidth: 1)
              )
              .allowsHitTesting(false)
              .accessibilityHidden(true)
          } else {
            declarativePreviewCard(widget: widget, cornerRadius: cornerR)
              .allowsHitTesting(false)
              .accessibilityHidden(true)
          }
        }
        .frame(width: widget.screen_width, height: widget.screen_height, alignment: .topLeading)
        .rotationEffect(.radians(widget.rotation_rad), anchor: .center)
        .offset(x: widget.screen_x, y: widget.screen_y)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .ignoresSafeArea()
  }

  private func activeWidgetFrame(widget: CanvasRenderedWidget, cornerRadius: Double) -> some View {
    ZStack(alignment: .topTrailing) {
      PooledWidgetWebView(
        widget: widget,
        resetToken: bridge.widgetSandboxResetToken,
        bridge: bridge
      )
      .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
          .strokeBorder(Color.primary.opacity(0.45), lineWidth: 1.5)
      )
      .shadow(color: .black.opacity(0.16), radius: 10, y: 3)

      Button {
        bridge.requestWidgetDeactivateWithSnapshot()
      } label: {
        HStack(spacing: 4) {
          Image(systemName: "checkmark")
            .font(.caption.weight(.semibold))
          CopyText(id: "widget.done", fallback: "Done", textStyle: .caption)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(.ultraThinMaterial, in: Capsule())
        .overlay(Capsule().strokeBorder(Color.primary.opacity(0.18), lineWidth: 1))
      }
      .buttonStyle(.plain)
      .padding(8)
    }
  }

  private func fallbackCard(widget: CanvasRenderedWidget, error: String, cornerRadius: Double) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 6) {
        Image(systemName: "exclamationmark.triangle")
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(.red)
        Text(widget.title?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? widget.bundle_id)
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(Color.primary)
          .lineLimit(1)
      }
      Text(error)
        .font(.footnote)
        .foregroundStyle(.secondary)
        .lineLimit(3)
      Spacer(minLength: 0)
      CopyText(id: "widget.fallback_title", fallback: "Widget unavailable", textStyle: .caption)
        .foregroundStyle(.secondary)
    }
    .padding(12)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .background(
      RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        .fill(Color(uiColor: .secondarySystemBackground))
    )
    .overlay(
      RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        .strokeBorder(Color.red.opacity(0.45), lineWidth: 1)
    )
  }

  private func declarativePreviewCard(widget: CanvasRenderedWidget, cornerRadius: Double) -> some View {
    let previewText = widget.summary?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
      ?? summarizeWidgetState(widget.state_json).nilIfEmpty
    return VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 6) {
        Image(systemName: "square.grid.2x2")
          .font(.subheadline)
          .foregroundStyle(.secondary)
        Text(widget.title?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? widget.bundle_id)
          .font(.subheadline.weight(.medium))
          .foregroundStyle(Color.primary)
          .lineLimit(1)
        Spacer(minLength: 4)
        CopyText(id: "widget.preview_badge", fallback: "Widget", textStyle: .caption2)
          .foregroundStyle(.secondary)
          .padding(.horizontal, 6)
          .padding(.vertical, 2)
          .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
      }
      Spacer(minLength: 0)
      if let previewText {
        Text(previewText)
          .font(.footnote.monospaced())
          .foregroundStyle(.secondary)
          .lineLimit(3)
      } else {
        CopyText(id: "widget.empty_state", fallback: "Double-tap to interact", textStyle: .footnote)
          .foregroundStyle(.secondary)
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .background(
      RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        .fill(Color(uiColor: .secondarySystemBackground))
    )
    .overlay(
      RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        .strokeBorder(Color.primary.opacity(0.16), lineWidth: 1)
    )
  }
}

/// Single pooled sandboxed `WKWebView` mounted only while `bridge.activeWidget != nil`.
struct PooledWidgetWebView: UIViewRepresentable {
  let widget: CanvasRenderedWidget
  let resetToken: Int
  let bridge: CanvasEngineBridge

  func makeCoordinator() -> Coordinator {
    Coordinator(bridge: bridge)
  }

  func makeUIView(context: Context) -> WKWebView {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = WKWebsiteDataStore.nonPersistent()
    config.preferences.javaScriptCanOpenWindowsAutomatically = false
    config.defaultWebpagePreferences.allowsContentJavaScript = true

    let proxy = WeakScriptMessageProxy(target: context.coordinator)
    config.userContentController.add(proxy, name: "widgetBridge")

    let webView = WKWebView(frame: .zero, configuration: config)
    webView.navigationDelegate = context.coordinator
    webView.isOpaque = false
    webView.backgroundColor = .clear
    webView.scrollView.isScrollEnabled = false

    context.coordinator.bind(webView: webView, widget: widget, resetToken: resetToken)
    return webView
  }

  func updateUIView(_ webView: WKWebView, context: Context) {
    context.coordinator.bind(webView: webView, widget: widget, resetToken: resetToken)
  }

  static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
    coordinator.teardown(webView: webView)
  }

  @MainActor
  private final class WeakScriptMessageProxy: NSObject, WKScriptMessageHandler {
    weak var target: Coordinator?

    init(target: Coordinator) {
      self.target = target
    }

    func userContentController(
      _ userContentController: WKUserContentController,
      didReceive message: WKScriptMessage
    ) {
      target?.handleScriptMessage(message)
    }
  }

  @MainActor
  final class Coordinator: NSObject, WKNavigationDelegate {
    private let bridge: CanvasEngineBridge
    private weak var activeWebView: WKWebView?
    private var loadedKey: String = ""
    private var activeNodeId: String = ""
    private var lastKnownStateJson: String = ""
    private var watchdogTask: Task<Void, Never>?

    init(bridge: CanvasEngineBridge) {
      self.bridge = bridge
    }

    func bind(webView: WKWebView, widget: CanvasRenderedWidget, resetToken: Int) {
      activeWebView = webView
      bridge.captureWidgetSnapshotOwnerId = ObjectIdentifier(self)
      bridge.captureActiveWidgetSnapshot = { [weak self] completion in
        guard let self else {
          completion(nil)
          return
        }
        self.captureSnapshot(completion: completion)
      }
      let key = "\(widget.node_id):\(resetToken):\(widget.html ?? "")"
      if key != loadedKey {
        loadedKey = key
        activeNodeId = widget.node_id
        lastKnownStateJson = widget.state_json
        armWatchdog(nodeId: widget.node_id)
        webView.loadHTMLString(buildWidgetSrcdoc(widget: widget), baseURL: nil)
        return
      }
      if widget.state_json != lastKnownStateJson {
        lastKnownStateJson = widget.state_json
        pushStateUpdate(to: webView, stateJson: widget.state_json)
      }
    }

    private func pushStateUpdate(to webView: WKWebView, stateJson: String) {
      guard let stateData = stateJson.data(using: .utf8),
            (try? JSONSerialization.jsonObject(with: stateData)) != nil
      else { return }
      let safeState = escapeInlineJson(stateJson)
      webView.evaluateJavaScript(
        "window.__widgetApplyStateUpdate && window.__widgetApplyStateUpdate(\(safeState));",
        completionHandler: nil
      )
    }

    func teardown(webView: WKWebView) {
      watchdogTask?.cancel()
      watchdogTask = nil
      if bridge.captureWidgetSnapshotOwnerId == ObjectIdentifier(self) {
        bridge.captureActiveWidgetSnapshot = nil
        bridge.captureWidgetSnapshotOwnerId = nil
      }
      webView.configuration.userContentController.removeScriptMessageHandler(forName: "widgetBridge")
      webView.navigationDelegate = nil
      webView.loadHTMLString("", baseURL: nil)
      activeWebView = nil
      loadedKey = ""
      activeNodeId = ""
      lastKnownStateJson = ""
    }

    func webView(
      _ webView: WKWebView,
      decidePolicyFor navigationAction: WKNavigationAction,
      decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
    ) {
      if let url = navigationAction.request.url, url.absoluteString == "about:blank" {
        decisionHandler(.allow)
      } else {
        decisionHandler(.cancel)
      }
    }

    private func armWatchdog(nodeId: String) {
      watchdogTask?.cancel()
      watchdogTask = Task { [weak self] in
        try? await Task.sleep(for: .milliseconds(2500))
        guard !Task.isCancelled, let self, self.activeNodeId == nodeId else { return }
        self.bridge.failWidget(nodeId: nodeId, message: "Widget timed out before becoming ready")
      }
    }

    private func captureSnapshot(completion: @escaping @MainActor @Sendable (String?) -> Void) {
      guard let webView = activeWebView else {
        completion(nil)
        return
      }
      let config = WKSnapshotConfiguration()
      webView.takeSnapshot(with: config) { image, _ in
        let dataUrl: String?
        if let png = image?.pngData() {
          let candidate = "data:image/png;base64,\(png.base64EncodedString())"
          dataUrl = isSafeSnapshotDataUrl(candidate) ? candidate : nil
        } else {
          dataUrl = nil
        }
        Task { @MainActor in
          completion(dataUrl)
        }
      }
    }

    func handleScriptMessage(_ message: WKScriptMessage) {
      guard message.name == "widgetBridge", !activeNodeId.isEmpty else { return }
      let nodeId = activeNodeId
      guard let dict = message.body as? [String: Any], let msgType = dict["type"] as? String else {
        watchdogTask?.cancel()
        bridge.failWidget(nodeId: nodeId, message: "Malformed widget message payload")
        return
      }
      switch msgType {
      case "ready":
        watchdogTask?.cancel()
        if bridge.activeWidget?.node_id == nodeId, bridge.activeWidget?.error_message != nil {
          bridge.updateWidgetRuntime(nodeId: nodeId, snapshotDataUrl: nil, errorMessage: "")
        }
      case "widgetState", "state":
        guard let stateJson = extractStateJson(from: dict) else {
          watchdogTask?.cancel()
          bridge.failWidget(nodeId: nodeId, message: "Invalid widget state payload")
          return
        }
        lastKnownStateJson = stateJson
        let summary = (dict["summary"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        bridge.updateWidgetState(nodeId: nodeId, stateJson: stateJson, summary: summary)
      case "snapshot":
        guard let dataUrl = dict["dataUrl"] as? String, isSafeSnapshotDataUrl(dataUrl) else {
          watchdogTask?.cancel()
          bridge.failWidget(nodeId: nodeId, message: "Unsafe widget snapshot payload")
          return
        }
        bridge.updateWidgetRuntime(nodeId: nodeId, snapshotDataUrl: dataUrl, errorMessage: nil)
      case "error":
        watchdogTask?.cancel()
        let raw = (dict["message"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        bridge.failWidget(nodeId: nodeId, message: raw.map { String($0.prefix(240)) } ?? "Widget runtime error")
      default:
        watchdogTask?.cancel()
        bridge.failWidget(nodeId: nodeId, message: "Unsupported widget message type")
      }
    }

    private func extractStateJson(from dict: [String: Any]) -> String? {
      if let rawJson = dict["stateJson"] as? String,
         let data = rawJson.data(using: .utf8),
         (try? JSONSerialization.jsonObject(with: data)) != nil
      {
        return rawJson
      }
      if let stateObj = dict["state"],
         JSONSerialization.isValidJSONObject(stateObj),
         let data = try? JSONSerialization.data(withJSONObject: stateObj),
         let encoded = String(data: data, encoding: .utf8)
      {
        return encoded
      }
      return nil
    }
  }
}
