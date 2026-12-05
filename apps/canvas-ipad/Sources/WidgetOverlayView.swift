import SwiftUI
import UIKit
import WebKit

private struct WidgetSrcdocSpecWire: Encodable {
  let host: String
  let widget_id: String
  let title: String?
  let html: String?
  let state_json: String
}

private struct ParsedWidgetMessageWire: Decodable {
  let type: String
  let stateJson: String?
  let summary: String?
  let dataUrl: String?
  let message: String?
}

func buildWidgetSrcdoc(widget: CanvasRenderedWidget) -> String {
  let title = widget.title?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? widget.bundle_id
  let spec = WidgetSrcdocSpecWire(
    host: "ipad",
    widget_id: widget.node_id,
    title: title,
    html: widget.html,
    state_json: widget.state_json
  )
  guard let data = try? JSONEncoder().encode(spec),
    let json = String(data: data, encoding: .utf8)
  else {
    return ""
  }
  return CanvasClientFFI.staticCall("build_widget_srcdoc", ["spec_json": json]) ?? ""
}

/// Explicitly release WebGL/WebGL2 GPU contexts, media playback, and `requestAnimationFrame` loops before detaching a `WKWebView`.
@MainActor
func releaseWidgetWebViewResources(_ webView: WKWebView) {
  let killScript =
    "try{window.requestAnimationFrame=function(){return 0};document.querySelectorAll('canvas').forEach(function(c){var g=c.getContext('webgl2')||c.getContext('webgl');if(g){var e=g.getExtension('WEBGL_lose_context');if(e)e.loseContext();}});}catch(_e){}"
  webView.evaluateJavaScript(killScript, completionHandler: nil)
  webView.pauseAllMediaPlayback()
  webView.closeAllMediaPresentations()
  webView.navigationDelegate = nil
  webView.stopLoading()
  webView.loadHTMLString("", baseURL: nil)
  webView.removeFromSuperview()
}

private extension String {
  var nilIfEmpty: String? {
    isEmpty ? nil : self
  }
}

/// Mounts the viewport-clipped active `WKWebView` when interacting and drives the bounded offscreen
/// crisp-tile rasterizer (`LiveWidgetTilePool`) for resting HTML widgets rendered on Metal.
struct WidgetOverlayView: View {
  @Environment(\.displayScale) private var displayScale
  let bridge: CanvasEngineBridge
  var viewportSize: CGSize = .zero
  @State private var tilePool: LiveWidgetTilePool?

  var body: some View {
    ZStack(alignment: .topLeading) {
      if let pool = tilePool {
        LiveWidgetTileHostView(pool: pool)
          .frame(width: 1, height: 1)
          .opacity(0.001)
          .allowsHitTesting(false)
      }
      if !bridge.isReadOnly, let widget = bridge.activeWidget, widget.is_interacting {
        let layout = ActiveWidgetViewportRect.compute(widget: widget, viewportSize: viewportSize)
        let cornerR = 12.0 * layout.zoom
        activeWidgetFrame(widget: widget, layout: layout, cornerRadius: cornerR)
          .frame(width: layout.frame.width, height: layout.frame.height, alignment: .topLeading)
          .rotationEffect(.radians(layout.rotationRad), anchor: .center)
          .offset(x: layout.frame.minX, y: layout.frame.minY)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .ignoresSafeArea()
    .allowsHitTesting(!bridge.isReadOnly && bridge.activeWidget?.is_interacting == true)
    .onAppear {
      let pool = tilePool ?? LiveWidgetTilePool(bridge: bridge)
      tilePool = pool
      syncTilePool(pool)
    }
    .onDisappear {
      tilePool?.dispose()
      tilePool = nil
    }
    .onChange(of: bridge.renderedWidgets) { _, _ in
      if let pool = tilePool { syncTilePool(pool) }
    }
    .onChange(of: bridge.activeWidget?.node_id) { _, _ in
      if let pool = tilePool { syncTilePool(pool) }
    }
    .onChange(of: bridge.isReadOnly) { _, _ in
      if let pool = tilePool { syncTilePool(pool) }
    }
    .onChange(of: viewportSize) { _, _ in
      if let pool = tilePool { syncTilePool(pool) }
    }
  }

  private func syncTilePool(_ pool: LiveWidgetTilePool) {
    pool.sync(
      widgets: bridge.renderedWidgets,
      activeWidgetId: bridge.activeWidget?.is_interacting == true ? bridge.activeWidget?.node_id : nil,
      viewportSize: viewportSize,
      dpr: Double(max(1.0, displayScale)),
      cameraMoving: bridge.isInteractingForFrameBudget,
      readOnly: bridge.isReadOnly
    )
  }

  private func activeWidgetFrame(
    widget: CanvasRenderedWidget,
    layout: ActiveWidgetViewportRect,
    cornerRadius: Double
  ) -> some View {
    ZStack(alignment: .topTrailing) {
      PooledWidgetWebView(
        widget: widget,
        layout: layout,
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
          ContextIcon(.check, size: 12, strokeWidth: 2.25)
          CopyText(id: "widget.done", fallback: "Done", textStyle: .caption)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(.ultraThinMaterial, in: Capsule())
        .overlay(Capsule().strokeBorder(Color.primary.opacity(0.18), lineWidth: 1))
      }
      .buttonStyle(NativeTapButtonStyle())
      .padding(8)
    }
  }
}

/// Single pooled sandboxed `WKWebView` mounted inside a viewport-clipped container while `bridge.activeWidget != nil`.
struct PooledWidgetWebView: UIViewRepresentable {
  let widget: CanvasRenderedWidget
  let layout: ActiveWidgetViewportRect
  let resetToken: Int
  let bridge: CanvasEngineBridge

  func makeCoordinator() -> Coordinator {
    Coordinator(bridge: bridge)
  }

  func makeUIView(context: Context) -> ActiveWidgetZoomContainerView {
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

    let container = ActiveWidgetZoomContainerView(webView: webView)
    container.applyLayout(layout)
    context.coordinator.bind(webView: webView, widget: widget, resetToken: resetToken)
    return container
  }

  func updateUIView(_ container: ActiveWidgetZoomContainerView, context: Context) {
    container.applyLayout(layout)
    context.coordinator.bind(webView: container.webView, widget: widget, resetToken: resetToken)
  }

  static func dismantleUIView(_ container: ActiveWidgetZoomContainerView, coordinator: Coordinator) {
    coordinator.teardown(webView: container.webView)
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
      let htmlTag = widget.html_hash.map(String.init) ?? (widget.html ?? "")
      let key = "\(widget.node_id):\(resetToken):\(htmlTag)"
      if key != loadedKey {
        loadedKey = key
        activeNodeId = widget.node_id
        lastKnownStateJson = widget.state_json
        armWatchdog(nodeId: widget.node_id)
        let resolvedHtml = widget.html ?? bridge.widgetHtml(forNodeId: widget.node_id)
        let srcWidget = resolvedHtml == widget.html ? widget : widget.withHtml(resolvedHtml)
        webView.loadHTMLString(buildWidgetSrcdoc(widget: srcWidget), baseURL: nil)
        return
      }
      if widget.state_json != lastKnownStateJson {
        lastKnownStateJson = widget.state_json
        pushStateUpdate(to: webView, stateJson: widget.state_json)
      }
    }

    private func pushStateUpdate(to webView: WKWebView, stateJson: String) {
      guard let safeState = CanvasClientFFI.staticCall("escape_valid_inline_state", ["raw": stateJson], as: String.self) else { return }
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
      releaseWidgetWebViewResources(webView)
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
      config.afterScreenUpdates = true
      webView.takeSnapshot(with: config) { image, _ in
        guard let image else {
          Task { @MainActor in completion(nil) }
          return
        }
        Task.detached(priority: .userInitiated) {
          let dataUrl = encodeBoundedWidgetSnapshotDataUrl(image)
          await MainActor.run { completion(dataUrl) }
        }
      }
    }

    enum ParsedScriptMessage: Equatable {
      case ready
      case widgetState(stateJson: String, summary: String?)
      case snapshot(dataUrl: String)
      case error(message: String)
      case rejected(reason: String)
    }

    static func parseScriptMessage(_ body: Any) -> ParsedScriptMessage {
      guard let dict = body as? [String: Any], let msgType = dict["type"] as? String else {
        return .rejected(reason: "Malformed widget message payload")
      }
      var wire: [String: Any] = ["type": msgType]
      switch msgType {
      case "ready":
        break
      case "widgetState", "state":
        if let rawJson = dict["stateJson"] as? String {
          wire["stateJson"] = rawJson
        } else if let stateVal = dict["state"] {
          wire["state"] = stateVal
        }
        if let summary = dict["summary"] as? String { wire["summary"] = summary }
      case "snapshot":
        if let dataUrl = dict["dataUrl"] as? String { wire["dataUrl"] = dataUrl }
      case "error":
        if let message = dict["message"] as? String { wire["message"] = message }
      default:
        return .rejected(reason: "Unsupported widget message type")
      }
      guard JSONSerialization.isValidJSONObject(wire),
        let rawData = try? JSONSerialization.data(withJSONObject: wire),
        let rawJson = String(data: rawData, encoding: .utf8),
        let parsed = CanvasClientFFI.staticCall(
          "parse_widget_post_message",
          ["raw_json": rawJson],
          as: ParsedWidgetMessageWire.self
        )
      else {
        switch msgType {
        case "widgetState", "state": return .rejected(reason: "Invalid widget state payload")
        case "snapshot": return .rejected(reason: "Unsafe widget snapshot payload")
        default: return .rejected(reason: "Malformed widget message payload")
        }
      }
      switch parsed.type {
      case "ready":
        return .ready
      case "widgetState":
        guard let stateJson = parsed.stateJson else { return .rejected(reason: "Invalid widget state payload") }
        return .widgetState(stateJson: stateJson, summary: parsed.summary)
      case "snapshot":
        guard let dataUrl = parsed.dataUrl else { return .rejected(reason: "Unsafe widget snapshot payload") }
        return .snapshot(dataUrl: dataUrl)
      case "error":
        return .error(message: parsed.message ?? "Widget runtime error")
      default:
        return .rejected(reason: "Unsupported widget message type")
      }
    }

    func handleScriptMessage(_ message: WKScriptMessage) {
      guard message.name == "widgetBridge", !activeNodeId.isEmpty else { return }
      let nodeId = activeNodeId
      switch Self.parseScriptMessage(message.body) {
      case .rejected(let reason):
        watchdogTask?.cancel()
        bridge.failWidget(nodeId: nodeId, message: reason)
      case .ready:
        watchdogTask?.cancel()
        if bridge.activeWidget?.node_id == nodeId, bridge.activeWidget?.error_message != nil {
          bridge.updateWidgetRuntime(nodeId: nodeId, snapshotDataUrl: nil, errorMessage: "")
        }
      case .widgetState(let stateJson, let summary):
        lastKnownStateJson = stateJson
        bridge.updateWidgetState(nodeId: nodeId, stateJson: stateJson, summary: summary)
      case .snapshot(let dataUrl):
        bridge.updateWidgetRuntime(nodeId: nodeId, snapshotDataUrl: dataUrl, errorMessage: nil)
      case .error(let errorMsg):
        watchdogTask?.cancel()
        bridge.failWidget(nodeId: nodeId, message: errorMsg)
      }
    }

    static let maxWidgetStateBytes = 256 * 1024

    static func extractStateJson(from dict: [String: Any]) -> String? {
      var payload = dict
      payload["type"] = "widgetState"
      if case .widgetState(let stateJson, _) = parseScriptMessage(payload) {
        return stateJson
      }
      return nil
    }
  }
}
