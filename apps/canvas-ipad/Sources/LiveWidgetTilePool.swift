import CoreGraphics
import Foundation
import SwiftUI
import UIKit
import WebKit

/// Bounded offscreen `WKWebView` pool (max 2 live slots) that rasterizes viewport-clipped crisp Retina tiles
/// for resting HTML widgets into `MetalImagePass` using `WKWebView.takeSnapshot(with:)` (`rect` + `snapshotWidth`).
@MainActor
final class LiveWidgetTilePool: NSObject, WKNavigationDelegate {
  private static let maxLiveSlots = 2
  private static let promoteMinZoom = 0.45
  private static let evictMinZoom = 0.38
  private static let promoteMinW = 140.0
  private static let promoteMinH = 100.0
  private static let evictMinW = 115.0
  private static let evictMinH = 82.0

  private final class Slot {
    let nodeId: String
    let webView: WKWebView
    var loadedContentKey = ""
    var isLoaded = false
    var desiredSlice: LiveWidgetSlice?
    var desiredSnapshotKey = ""
    var completedSnapshotKey = ""
    var settleTask: Task<Void, Never>?

    init(nodeId: String, webView: WKWebView) {
      self.nodeId = nodeId
      self.webView = webView
    }
  }

  private weak var hostView: UIView?
  private weak var bridge: CanvasEngineBridge?
  private var slots: [String: Slot] = [:]
  private var lru: [String] = []
  private var pendingQueue: [String] = []
  private var activeSnapshotNodeId: String?
  private var settleCameraTask: Task<Void, Never>?
  private var lastSyncArgs: (widgets: [CanvasRenderedWidget], activeId: String?, viewport: CGSize, dpr: Double)?
  private var disposed = false
  nonisolated(unsafe) private var memoryWarningObserver: NSObjectProtocol?

  init(bridge: CanvasEngineBridge) {
    self.bridge = bridge
    super.init()
    memoryWarningObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.didReceiveMemoryWarningNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      Task { @MainActor [weak self] in
        self?.evictAllSlots()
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
    for slot in slots.values where slot.webView.superview !== view {
      view.addSubview(slot.webView)
    }
  }

  func sync(
    widgets: [CanvasRenderedWidget],
    activeWidgetId: String?,
    viewportSize: CGSize,
    dpr: Double,
    cameraMoving: Bool
  ) {
    guard !disposed, viewportSize.width > 10, viewportSize.height > 10 else { return }
    lastSyncArgs = (widgets, activeWidgetId, viewportSize, dpr)
    settleCameraTask?.cancel()
    if cameraMoving {
      settleCameraTask = Task { @MainActor [weak self] in
        try? await Task.sleep(for: .milliseconds(160))
        guard !Task.isCancelled, let self, !self.disposed, let args = self.lastSyncArgs else { return }
        self.sync(
          widgets: args.widgets,
          activeWidgetId: args.activeId,
          viewportSize: args.viewport,
          dpr: args.dpr,
          cameraMoving: false
        )
      }
    }
    let eligible = selectEligibleWidgets(widgets: widgets, activeWidgetId: activeWidgetId)
    let wantedIds = Set(eligible.map(\.node_id))

    for id in Array(slots.keys) where !wantedIds.contains(id) {
      removeSlot(nodeId: id)
    }
    bridge?.liveWidgetTileBridge.retainOnly(wantedIds)

    for widget in eligible {
      let slot = ensureSlot(for: widget.node_id)
      let slice = LiveWidgetSlicePlanner.compute(
        pose: LiveWidgetPose(widget: widget),
        viewportSize: viewportSize,
        dpr: dpr,
        cameraMoving: cameraMoving,
        previous: slot.desiredSlice
      )
      slot.desiredSlice = slice
      applySliceLayout(to: slot, slice: slice)
      let contentKey = "\(widget.node_id):\(widget.html ?? ""):\(widget.state_json)"
      let snapKey =
        "\(contentKey)|\(slice.cropX),\(slice.cropY),\(slice.cropW)x\(slice.cropH)@\(slice.rasterScale)"
      slot.desiredSnapshotKey = snapKey

      if slot.loadedContentKey != contentKey {
        slot.loadedContentKey = contentKey
        slot.isLoaded = false
        slot.completedSnapshotKey = ""
        slot.settleTask?.cancel()
        let srcdoc = buildWidgetSrcdoc(widget: widget)
        slot.webView.loadHTMLString(Self.injectSliceStyle(into: srcdoc, slice: slice), baseURL: nil)
      } else if slot.isLoaded && slot.completedSnapshotKey != snapKey {
        enqueueSnapshot(nodeId: widget.node_id)
      }
    }
    drainSnapshotQueue()
  }

  private func applySliceLayout(to slot: Slot, slice: LiveWidgetSlice) {
    let hostSize = CGSize(width: slice.hostPointW, height: slice.hostPointH)
    if slot.webView.frame.size != hostSize {
      slot.webView.frame = CGRect(origin: .zero, size: hostSize)
    }
    if abs(slot.webView.pageZoom - 1.0) > 1e-4 {
      slot.webView.pageZoom = 1.0
    }
    if slot.isLoaded {
      slot.webView.evaluateJavaScript(
        "window.__canvasSetTileSlice&&window.__canvasSetTileSlice(\(slice.worldW),\(slice.worldH),\(slice.cropX),\(slice.cropY),\(slice.rasterScale));",
        completionHandler: nil
      )
    }
  }

  private static func injectSliceStyle(into srcdoc: String, slice: LiveWidgetSlice) -> String {
    let patch = """
    <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"><style id="__canvas_tile_slice_css">html{width:\(slice.worldW)px!important;height:\(slice.worldH)px!important;margin:0!important;padding:0!important;overflow:hidden!important;transform-origin:0 0!important;transform:scale(\(slice.rasterScale)) translate(\(-slice.cropX)px,\(-slice.cropY)px)!important;-webkit-text-size-adjust:none!important}body{width:\(slice.worldW)px!important;height:\(slice.worldH)px!important;overflow:hidden!important}</style><script>window.__canvasSetTileSlice=function(w,h,cx,cy,s){var r=document.documentElement,b=document.body;r.style.setProperty("width",w+"px","important");r.style.setProperty("height",h+"px","important");r.style.setProperty("transform","scale("+s+") translate("+(-cx)+"px,"+(-cy)+"px)","important");if(b){b.style.setProperty("width",w+"px","important");b.style.setProperty("height",h+"px","important");}};</script>
    """
    if let range = srcdoc.range(of: "</head>", options: .caseInsensitive) {
      return srcdoc.replacingCharacters(in: range, with: "\(patch)</head>")
    }
    return patch + srcdoc
  }

  func dispose() {
    guard !disposed else { return }
    disposed = true
    settleCameraTask?.cancel()
    settleCameraTask = nil
    lastSyncArgs = nil
    if let obs = memoryWarningObserver {
      NotificationCenter.default.removeObserver(obs)
      memoryWarningObserver = nil
    }
    evictAllSlots()
    bridge?.liveWidgetTileBridge.retainOnly([])
  }

  // MARK: - WKNavigationDelegate

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    guard !disposed, let slot = slots.values.first(where: { $0.webView === webView }) else { return }
    slot.settleTask?.cancel()
    let expectedKey = slot.loadedContentKey
    slot.settleTask = Task { @MainActor [weak self, weak slot] in
      try? await Task.sleep(for: .milliseconds(45))
      guard !Task.isCancelled, let self, !self.disposed, let slot, slot.loadedContentKey == expectedKey else {
        return
      }
      slot.isLoaded = true
      if slot.completedSnapshotKey != slot.desiredSnapshotKey {
        self.enqueueSnapshot(nodeId: slot.nodeId)
        self.drainSnapshotQueue()
      }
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

  // MARK: - Eligibility & Pool Management

  private func selectEligibleWidgets(
    widgets: [CanvasRenderedWidget],
    activeWidgetId: String?
  ) -> [CanvasRenderedWidget] {
    let candidates = widgets.filter { w in
      guard w.node_id != activeWidgetId,
        w.bundle_id != "app.frame",
        w.error_message == nil,
        let html = w.html?.trimmingCharacters(in: .whitespacesAndNewlines),
        !html.isEmpty
      else {
        return false
      }
      let alreadyLive = slots[w.node_id] != nil
      let minZoom = alreadyLive ? Self.evictMinZoom : Self.promoteMinZoom
      let minW = alreadyLive ? Self.evictMinW : Self.promoteMinW
      let minH = alreadyLive ? Self.evictMinH : Self.promoteMinH
      return w.zoom >= minZoom && w.screen_width >= minW && w.screen_height >= minH
    }
    let sorted = candidates.sorted { a, b in
      if a.is_selected != b.is_selected { return a.is_selected }
      return (a.screen_width * a.screen_height) > (b.screen_width * b.screen_height)
    }
    return Array(sorted.prefix(Self.maxLiveSlots))
  }

  private func ensureSlot(for nodeId: String) -> Slot {
    if let existing = slots[nodeId] {
      touchLru(nodeId)
      return existing
    }
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.preferences.javaScriptCanOpenWindowsAutomatically = false
    config.defaultWebpagePreferences.allowsContentJavaScript = true

    let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 320, height: 220), configuration: config)
    webView.navigationDelegate = self
    webView.isOpaque = false
    webView.backgroundColor = .clear
    webView.scrollView.isScrollEnabled = false
    webView.scrollView.contentInsetAdjustmentBehavior = .never
    webView.isUserInteractionEnabled = false
    hostView?.addSubview(webView)

    let slot = Slot(nodeId: nodeId, webView: webView)
    slots[nodeId] = slot
    touchLru(nodeId)
    while lru.count > Self.maxLiveSlots {
      let oldest = lru.removeFirst()
      removeSlot(nodeId: oldest)
    }
    return slot
  }

  private func removeSlot(nodeId: String) {
    guard let slot = slots.removeValue(forKey: nodeId) else { return }
    slot.settleTask?.cancel()
    slot.webView.navigationDelegate = nil
    slot.webView.stopLoading()
    slot.webView.removeFromSuperview()
    lru.removeAll { $0 == nodeId }
    pendingQueue.removeAll { $0 == nodeId }
  }

  private func evictAllSlots() {
    for id in Array(slots.keys) {
      removeSlot(nodeId: id)
    }
    pendingQueue.removeAll()
    activeSnapshotNodeId = nil
  }

  private func touchLru(_ nodeId: String) {
    lru.removeAll { $0 == nodeId }
    lru.append(nodeId)
  }

  // MARK: - Serialized Snapshot Queue

  private func enqueueSnapshot(nodeId: String) {
    if !pendingQueue.contains(nodeId) {
      pendingQueue.append(nodeId)
    }
  }

  private func drainSnapshotQueue() {
    guard !disposed, activeSnapshotNodeId == nil, !pendingQueue.isEmpty else { return }
    let nodeId = pendingQueue.removeFirst()
    guard let slot = slots[nodeId],
      slot.isLoaded,
      let slice = slot.desiredSlice,
      slot.completedSnapshotKey != slot.desiredSnapshotKey
    else {
      drainSnapshotQueue()
      return
    }
    activeSnapshotNodeId = nodeId
    let capturedKey = slot.desiredSnapshotKey
    applySliceLayout(to: slot, slice: slice)
    let config = WKSnapshotConfiguration()
    config.rect = CGRect(x: 0, y: 0, width: slice.hostPointW, height: slice.hostPointH)
    config.snapshotWidth = NSNumber(value: slice.hostPointW)
    config.afterScreenUpdates = true

    slot.webView.takeSnapshot(with: config) { [weak self] image, _ in
      Task { @MainActor [weak self] in
        guard let self else { return }
        self.activeSnapshotNodeId = nil
        if !self.disposed,
          let currentSlot = self.slots[nodeId],
          let cgImage = image?.cgImage
        {
          currentSlot.completedSnapshotKey = capturedKey
          self.bridge?.liveWidgetTileBridge.publish(
            nodeId: nodeId,
            cgImage: cgImage,
            uvRect: slice.uvRect
          )
          if currentSlot.desiredSnapshotKey != capturedKey {
            self.enqueueSnapshot(nodeId: nodeId)
          }
        }
        self.drainSnapshotQueue()
      }
    }
  }
}

/// Invisible 1x1 attached UIView host allowing offscreen `WKWebView` slots to paint via WebKit's GPU compositor.
struct LiveWidgetTileHostView: UIViewRepresentable {
  let pool: LiveWidgetTilePool

  func makeUIView(context: Context) -> UIView {
    let view = UIView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
    view.clipsToBounds = true
    view.isUserInteractionEnabled = false
    view.backgroundColor = .clear
    pool.attachHostView(view)
    return view
  }

  func updateUIView(_ uiView: UIView, context: Context) {
    pool.attachHostView(uiView)
  }
}
