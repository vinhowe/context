import CoreGraphics
import Foundation
import SwiftUI
import UIKit
import WebKit

/// Ephemeral offscreen `WKWebView` tile rasterizer for resting HTML widgets rendered on Metal.
///
/// Key 120Hz invariants:
/// - **Zero steady-state offscreen `WKWebView`s:** creates at most ONE ephemeral `WKWebView` while
///   capturing a static Retina tile and tears it down immediately after `takeSnapshot` publishes,
///   preventing background WebGL2 / `requestAnimationFrame` loops from competing with Metal.
/// - **Strictly gated on settled camera (`!isCameraMoving && !isCameraSettling`):** cancels any
///   in-flight capture immediately when pan/zoom begins and waits 160ms after gesture end before
///   capturing new slices.
/// - **Zero per-frame `evaluateJavaScript`:** the target slice transform is baked directly into the
///   ephemeral `WKWebView`'s HTML at load time.
@MainActor
final class LiveWidgetTilePool: NSObject, WKNavigationDelegate {
  private static let maxRetainedTiles = 2
  private static let promoteMinZoom = 0.45
  private static let evictMinZoom = 0.38
  private static let deepZoomPromoteMinZoom = 1.35
  private static let deepZoomEvictMinZoom = 1.20
  private static let promoteMinW = 140.0
  private static let promoteMinH = 100.0
  private static let evictMinW = 115.0
  private static let evictMinH = 82.0
  private static let cameraSettleMs = 280
  private static let postLoadSettleMs = 80

  private final class TileState {
    let nodeId: String
    var widget: CanvasRenderedWidget
    var desiredSlice: LiveWidgetSlice
    var desiredSnapshotKey: String
    var completedSnapshotKey = ""
    var failedAttempts = 0

    init(
      nodeId: String,
      widget: CanvasRenderedWidget,
      desiredSlice: LiveWidgetSlice,
      desiredSnapshotKey: String
    ) {
      self.nodeId = nodeId
      self.widget = widget
      self.desiredSlice = desiredSlice
      self.desiredSnapshotKey = desiredSnapshotKey
    }
  }

  private final class ActiveCapture {
    let nodeId: String
    let snapshotKey: String
    let slice: LiveWidgetSlice
    let webView: WKWebView
    var settleTask: Task<Void, Never>?

    init(nodeId: String, snapshotKey: String, slice: LiveWidgetSlice, webView: WKWebView) {
      self.nodeId = nodeId
      self.snapshotKey = snapshotKey
      self.slice = slice
      self.webView = webView
    }
  }

  private weak var hostView: UIView?
  private weak var bridge: CanvasEngineBridge?
  private var states: [String: TileState] = [:]
  private var pendingQueue: [String] = []
  private var activeCapture: ActiveCapture?
  private var isCameraMoving = false
  private var isCameraSettling = false
  private var settleCameraTask: Task<Void, Never>?
  private var disposed = false
  nonisolated(unsafe) private var memoryWarningObserver: NSObjectProtocol?

  var debugActiveWebViewCount: Int { activeCapture == nil ? 0 : 1 }
  var debugRetainedStateCount: Int { states.count }
  var debugPendingQueueCount: Int { pendingQueue.count }
  var requireAttachedWindowForCapture = true

  init(bridge: CanvasEngineBridge) {
    self.bridge = bridge
    super.init()
    bridge.liveWidgetTileBridge.onCameraMovingChange = { [weak self] moving in
      self?.setCameraMoving(moving)
    }
    memoryWarningObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.didReceiveMemoryWarningNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      Task { @MainActor [weak self] in
        self?.evictAll()
      }
    }
  }

  deinit {
    if let obs = memoryWarningObserver {
      NotificationCenter.default.removeObserver(obs)
    }
  }

  func attachHostView(_ view: UIView) {
    hostView = view
    if let webView = activeCapture?.webView, webView.superview !== view {
      view.addSubview(webView)
    }
    if view.window != nil {
      drainSnapshotQueue()
    }
  }

  func setCameraMoving(_ moving: Bool) {
    guard !disposed else { return }
    if moving {
      isCameraMoving = true
      isCameraSettling = false
      settleCameraTask?.cancel()
      settleCameraTask = nil
      cancelActiveCapture()
      return
    }
    guard isCameraMoving || isCameraSettling else { return }
    isCameraMoving = false
    isCameraSettling = true
    settleCameraTask?.cancel()
    settleCameraTask = Task { @MainActor [weak self] in
      try? await Task.sleep(for: .milliseconds(Self.cameraSettleMs))
      guard !Task.isCancelled, let self, !self.disposed, !self.isCameraMoving else { return }
      self.isCameraSettling = false
      self.drainSnapshotQueue()
    }
  }

  func sync(
    widgets: [CanvasRenderedWidget],
    activeWidgetId: String?,
    viewportSize: CGSize,
    dpr: Double,
    cameraMoving: Bool,
    readOnly: Bool = false
  ) {
    guard !disposed, viewportSize.width > 10, viewportSize.height > 10 else { return }
    if cameraMoving {
      setCameraMoving(true)
      return
    }
    let eligible = selectEligibleWidgets(
      widgets: widgets,
      activeWidgetId: activeWidgetId,
      readOnly: readOnly
    )
    let wantedIds = Set(eligible.map(\.node_id))

    for id in Array(states.keys) where !wantedIds.contains(id) {
      states.removeValue(forKey: id)
      pendingQueue.removeAll { $0 == id }
      if activeCapture?.nodeId == id {
        cancelActiveCapture()
      }
    }
    if let activeId = activeWidgetId, activeCapture?.nodeId == activeId {
      cancelActiveCapture()
    }
    bridge?.liveWidgetTileBridge.retainOnly(wantedIds)

    for widget in eligible {
      let existing = states[widget.node_id]
      let slice = LiveWidgetSlicePlanner.compute(
        pose: LiveWidgetPose(widget: widget),
        viewportSize: viewportSize,
        dpr: dpr,
        cameraMoving: false,
        previous: existing?.desiredSlice
      )
      let htmlTag = widget.html_hash.map { String($0) } ?? (widget.html ?? "")
      let contentKey = "\(widget.node_id):\(htmlTag):\(widget.state_json)"
      let snapKey =
        "\(contentKey)|\(slice.cropX),\(slice.cropY),\(slice.cropW)x\(slice.cropH)@\(slice.rasterScale)"

      if let existing {
        if existing.desiredSnapshotKey != snapKey {
          existing.failedAttempts = 0
        }
        existing.widget = widget
        existing.desiredSlice = slice
        existing.desiredSnapshotKey = snapKey
      } else {
        states[widget.node_id] = TileState(
          nodeId: widget.node_id,
          widget: widget,
          desiredSlice: slice,
          desiredSnapshotKey: snapKey
        )
      }

      if let cap = activeCapture, cap.nodeId == widget.node_id, cap.snapshotKey != snapKey {
        cancelActiveCapture()
      }
      if states[widget.node_id]?.completedSnapshotKey != snapKey {
        enqueueSnapshot(nodeId: widget.node_id)
      }
    }
    drainSnapshotQueue()
  }

  func dispose() {
    guard !disposed else { return }
    disposed = true
    bridge?.liveWidgetTileBridge.onCameraMovingChange = nil
    settleCameraTask?.cancel()
    settleCameraTask = nil
    if let obs = memoryWarningObserver {
      NotificationCenter.default.removeObserver(obs)
      memoryWarningObserver = nil
    }
    evictAll()
    bridge?.liveWidgetTileBridge.retainOnly([])
  }

  // MARK: - WKNavigationDelegate

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    guard !disposed, let capture = activeCapture, capture.webView === webView else { return }
    capture.settleTask?.cancel()
    capture.settleTask = Task { @MainActor [weak self, weak capture] in
      try? await Task.sleep(for: .milliseconds(Self.postLoadSettleMs))
      guard !Task.isCancelled,
        let self,
        !self.disposed,
        !self.isCameraMoving,
        !self.isCameraSettling,
        let capture,
        self.activeCapture === capture
      else {
        return
      }
      self.captureSnapshot(for: capture)
    }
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

  // MARK: - Eligibility & Ephemeral Capture Queue

  private func selectEligibleWidgets(
    widgets: [CanvasRenderedWidget],
    activeWidgetId: String?,
    readOnly: Bool
  ) -> [CanvasRenderedWidget] {
    guard !readOnly else { return [] }
    let candidates = widgets.filter { w in
      let eligibleWidget = w.node_id != activeWidgetId
        && w.bundle_id != "app.frame"
        && !w.untrusted
        && !w.is_paused
        && w.error_message == nil
        && w.hasHtmlContent
      guard eligibleWidget else { return false }
      let alreadyTracked = states[w.node_id] != nil
      let hasSnapshot = w.has_snapshot || (bridge?.hasCachedWidgetSnapshot(nodeId: w.node_id) ?? false)
      let basePromoteZoom = hasSnapshot ? Self.deepZoomPromoteMinZoom : Self.promoteMinZoom
      let baseEvictZoom = hasSnapshot ? Self.deepZoomEvictMinZoom : Self.evictMinZoom
      let minZoom = alreadyTracked ? baseEvictZoom : basePromoteZoom
      let minW = alreadyTracked ? Self.evictMinW : Self.promoteMinW
      let minH = alreadyTracked ? Self.evictMinH : Self.promoteMinH
      return w.zoom >= minZoom && w.screen_width >= minW && w.screen_height >= minH
    }
    let sorted = candidates.sorted { a, b in
      if a.is_selected != b.is_selected { return a.is_selected }
      return (a.screen_width * a.screen_height) > (b.screen_width * b.screen_height)
    }
    return Array(sorted.prefix(Self.maxRetainedTiles))
  }

  private func enqueueSnapshot(nodeId: String) {
    if !pendingQueue.contains(nodeId) {
      pendingQueue.append(nodeId)
    }
  }

  private func drainSnapshotQueue() {
    guard !disposed,
      !isCameraMoving,
      !isCameraSettling,
      activeCapture == nil,
      !pendingQueue.isEmpty,
      let hostView,
      hostView.window != nil || !requireAttachedWindowForCapture
    else {
      return
    }
    while !pendingQueue.isEmpty {
      let nodeId = pendingQueue.removeFirst()
      guard let state = states[nodeId], state.completedSnapshotKey != state.desiredSnapshotKey else {
        continue
      }
      startCapture(for: state)
      return
    }
  }

  private func startCapture(for state: TileState) {
    let slice = state.desiredSlice
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.preferences.javaScriptCanOpenWindowsAutomatically = false
    config.defaultWebpagePreferences.allowsContentJavaScript = true

    let webView = WKWebView(
      frame: CGRect(origin: .zero, size: CGSize(width: slice.hostPointW, height: slice.hostPointH)),
      configuration: config
    )
    webView.navigationDelegate = self
    webView.isOpaque = false
    webView.backgroundColor = .clear
    webView.scrollView.isScrollEnabled = false
    webView.scrollView.contentInsetAdjustmentBehavior = .never
    webView.isUserInteractionEnabled = false
    hostView?.addSubview(webView)

    let capture = ActiveCapture(
      nodeId: state.nodeId,
      snapshotKey: state.desiredSnapshotKey,
      slice: slice,
      webView: webView
    )
    activeCapture = capture
    let resolvedHtml = state.widget.html ?? bridge?.widgetHtml(forNodeId: state.nodeId)
    let srcWidget = resolvedHtml == state.widget.html ? state.widget : state.widget.withHtml(resolvedHtml)
    webView.loadHTMLString(Self.injectSliceStyle(into: buildWidgetSrcdoc(widget: srcWidget), slice: slice), baseURL: nil)
  }

  private func captureSnapshot(for capture: ActiveCapture) {
    let config = WKSnapshotConfiguration()
    config.rect = CGRect(x: 0, y: 0, width: capture.slice.hostPointW, height: capture.slice.hostPointH)
    config.snapshotWidth = NSNumber(value: capture.slice.hostPointW)
    config.afterScreenUpdates = true

    capture.webView.takeSnapshot(with: config) { [weak self, weak capture] image, _ in
      Task { @MainActor [weak self, weak capture] in
        guard let self, let capture else { return }
        let isCurrent = self.activeCapture === capture
        if isCurrent {
          self.teardownCapture(capture)
          self.activeCapture = nil
        }
        if isCurrent,
          !self.disposed,
          let state = self.states[capture.nodeId]
        {
          if let cgImage = image?.cgImage {
            state.failedAttempts = 0
            state.completedSnapshotKey = capture.snapshotKey
            self.bridge?.liveWidgetTileBridge.publish(
              nodeId: capture.nodeId,
              cgImage: cgImage,
              uvRect: capture.slice.uvRect
            )
            if state.desiredSnapshotKey != capture.snapshotKey {
              self.enqueueSnapshot(nodeId: capture.nodeId)
            }
          } else if state.failedAttempts < 2 {
            state.failedAttempts += 1
            let retryId = capture.nodeId
            Task { @MainActor [weak self] in
              try? await Task.sleep(for: .milliseconds(120))
              guard let self, !self.disposed else { return }
              self.enqueueSnapshot(nodeId: retryId)
              self.drainSnapshotQueue()
            }
          }
        }
        self.drainSnapshotQueue()
      }
    }
  }

  private func cancelActiveCapture() {
    guard let capture = activeCapture else { return }
    activeCapture = nil
    teardownCapture(capture)
    if let state = states[capture.nodeId], state.completedSnapshotKey != state.desiredSnapshotKey {
      enqueueSnapshot(nodeId: capture.nodeId)
    }
  }

  private func teardownCapture(_ capture: ActiveCapture) {
    capture.settleTask?.cancel()
    capture.settleTask = nil
    releaseWidgetWebViewResources(capture.webView)
  }

  private func evictAll() {
    cancelActiveCapture()
    states.removeAll()
    pendingQueue.removeAll()
  }

  private static func injectSliceStyle(into srcdoc: String, slice: LiveWidgetSlice) -> String {
    let patch = """
    <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"><style id="__canvas_tile_slice_css">html{width:\(slice.worldW)px!important;height:\(slice.worldH)px!important;margin:0!important;padding:0!important;overflow:hidden!important;transform-origin:0 0!important;transform:scale(\(slice.rasterScale)) translate(\(-slice.cropX)px,\(-slice.cropY)px)!important;-webkit-text-size-adjust:none!important}body{width:\(slice.worldW)px!important;height:\(slice.worldH)px!important;overflow:hidden!important}</style>
    """
    if let range = srcdoc.range(of: "</head>", options: .caseInsensitive) {
      return srcdoc.replacingCharacters(in: range, with: "\(patch)</head>")
    }
    return patch + srcdoc
  }
}

private final class TileHostContainerView: UIView {
  var onDidMoveToWindow: (@MainActor (UIView) -> Void)?

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil {
      onDidMoveToWindow?(self)
    }
  }
}

/// Invisible 1x1 attached UIView host allowing an ephemeral offscreen `WKWebView` to paint via WebKit's GPU compositor.
struct LiveWidgetTileHostView: UIViewRepresentable {
  let pool: LiveWidgetTilePool

  func makeUIView(context: Context) -> UIView {
    let view = TileHostContainerView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
    view.clipsToBounds = true
    view.isUserInteractionEnabled = false
    view.backgroundColor = .clear
    view.onDidMoveToWindow = { [weak pool] host in
      pool?.attachHostView(host)
    }
    pool.attachHostView(view)
    return view
  }

  func updateUIView(_ uiView: UIView, context: Context) {
    if let container = uiView as? TileHostContainerView {
      container.onDidMoveToWindow = { [weak pool] host in
        pool?.attachHostView(host)
      }
    }
    pool.attachHostView(uiView)
  }
}
