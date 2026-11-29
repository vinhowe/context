#if DEBUG
  import Foundation
  import SwiftUI

  extension ScreenPeerPresence {
    init(
      clientId: String,
      displayName: String,
      isAgent: Bool,
      clientKind: String,
      screenX: Double?,
      screenY: Double?,
      tool: String,
      hue: Float
    ) {
      self.client_id = clientId
      self.display_name = displayName
      self.is_agent = isAgent
      self.client_kind = clientKind
      self.screen_x = screenX
      self.screen_y = screenY
      self.tool = tool
      self.hue = hue
    }
  }

  /// Deterministic `#if DEBUG` launch scenarios for headless iPad simulator screenshots.
  /// Driven by process launch arguments:
  ///   -shot-scene <default|empty|peers|selection|palette|review>
  ///   -shot-query <text>
  ///   -shot-dock <bottom|top|left|right>
  ///   -shot-offline
  @MainActor
  enum DebugShotScenario {
    enum Scene: String {
      case `default`
      case empty
      case peers
      case selection
      case palette
      case review
    }

    nonisolated private static let dockDefaultsKey = "canvas.toolbarDockEdge"
    private static var hasApplied = false

    nonisolated static var requestedScene: Scene? {
      guard let raw = argumentValue(for: "-shot-scene") else { return nil }
      return Scene(rawValue: raw.lowercased())
    }

    nonisolated static var paletteQuery: String? {
      argumentValue(for: "-shot-query")
    }

    nonisolated static var requestedDockEdge: String? {
      guard let raw = argumentValue(for: "-shot-dock")?.lowercased() else { return nil }
      let valid: Set<String> = ["bottom", "top", "left", "right"]
      return valid.contains(raw) ? raw : nil
    }

    nonisolated static var isOfflineRequested: Bool {
      ProcessInfo.processInfo.arguments.contains("-shot-offline")
    }

    nonisolated static var isActive: Bool {
      requestedScene != nil
    }

    /// Always disable live sync whenever `-shot-scene` or `-shot-offline` is passed so
    /// deterministic screenshots stay hermetic and never mutate the live board on neutron.
    nonisolated static var shouldDisableSync: Bool {
      isOfflineRequested || isActive
    }

    /// Apply `UserDefaults` overrides before SwiftUI views read `@AppStorage`.
    nonisolated static func applyDefaultsIfRequested() {
      if let edge = requestedDockEdge {
        UserDefaults.standard.set(edge, forKey: dockDefaultsKey)
      } else if isActive {
        UserDefaults.standard.set("bottom", forKey: dockDefaultsKey)
      }
    }

    static func applyIfRequested(
      bridge: CanvasEngineBridge,
      review: ReviewStore,
      viewport: CGSize
    ) {
      guard !hasApplied, let scene = requestedScene else { return }
      guard viewport.width >= 200, viewport.height >= 200 else { return }
      hasApplied = true

      switch scene {
      case .empty:
        bridge.setToolMode(.select)
      case .default:
        populateSampleBoard(bridge: bridge, viewport: viewport, selectCard: false)
      case .peers:
        populateSampleBoard(bridge: bridge, viewport: viewport, selectCard: false)
        bridge.syncStatus = .online
        bridge.remotePeers = mockPeers(for: viewport)
      case .selection:
        populateSampleBoard(bridge: bridge, viewport: viewport, selectCard: true)
      case .palette:
        populateSampleBoard(bridge: bridge, viewport: viewport, selectCard: false)
        bridge.isPaletteOpen = true
      case .review:
        populateSampleBoard(bridge: bridge, viewport: viewport, selectCard: false)
        review.reviewMode = true
      }

      _ = bridge.prepareFrame(viewportW: Double(viewport.width), viewportH: Double(viewport.height))
      bridge.onNeedsRedraw?()
    }

    // MARK: - Sample Board Builders

    private static func populateSampleBoard(
      bridge: CanvasEngineBridge,
      viewport: CGSize,
      selectCard: Bool
    ) {
      let w = Double(viewport.width)
      let h = Double(viewport.height)
      let cx = w * 0.5
      let cy = h * 0.5
      let secW = min(680.0, w - 96.0)
      let secH = min(420.0, h - 260.0)
      let secX0 = cx - secW * 0.5
      let secY0 = cy - secH * 0.5

      createSampleSection(
        bridge: bridge,
        rect: CGRect(x: secX0, y: secY0, width: secW, height: secH),
        viewport: viewport
      )
      let cardId = createSampleCard(
        bridge: bridge,
        targetCenter: CGPoint(x: secX0 + min(185.0, secW * 0.30), y: secY0 + min(135.0, secH * 0.38))
      )
      drawSampleInkStroke(
        bridge: bridge,
        startX: secX0 + min(375.0, secW * 0.56),
        endX: secX0 + secW - 36.0,
        midY: cy + 28.0
      )

      bridge.setToolMode(.select)
      bridge.refreshRenderedCards(viewportW: w, viewportH: h)

      if selectCard, let cardId, let card = bridge.renderedCards.first(where: { $0.node_id == cardId }) {
        selectAndRotateCard(bridge: bridge, card: card)
      } else {
        bridge.selectPointerDown(x: 24, y: 24)
        bridge.selectPointerUp(x: 24, y: 24)
      }
    }

    private static func createSampleSection(
      bridge: CanvasEngineBridge,
      rect: CGRect,
      viewport: CGSize
    ) {
      bridge.setToolMode(.section)
      let x0 = Double(rect.minX)
      let y0 = Double(rect.minY)
      let x1 = Double(rect.maxX)
      let y1 = Double(rect.maxY)
      bridge.pointerDownUnified(x: x0, y: y0, tsMs: 100, pressure: 0.5)
      bridge.pointerMoveUnifiedBatch([x1, y1, 140, 0.5])
      bridge.pointerUpUnified(x: x1, y: y1, tsMs: 160, pressure: 0.5)
      bridge.refreshRenderedSections(viewportW: Double(viewport.width), viewportH: Double(viewport.height))
      if let section = bridge.renderedSections.first {
        bridge.setSectionTitle(nodeId: section.node_id, title: "Workspace Notes")
        bridge.setSelectionSectionFill(OklchColor(l: 0.72, c: 0.06, h: 245))
      }
    }

    private static func createSampleCard(
      bridge: CanvasEngineBridge,
      targetCenter: CGPoint
    ) -> String? {
      bridge.createCardCentered(
        viewportW: Double(targetCenter.x) * 2.0,
        viewportH: Double(targetCenter.y) * 2.0
      )
      guard let nodeId = bridge.editSession?.node_id else { return nil }
      let sampleText = """
      # Spatial Notes

      Deterministic layout with $E = mc^2$ and $\\sum_{i=1}^{n} x_i$.

      - Rust core + Metal 120Hz
      - Offline-first CRDT sync
      """
      bridge.applyTextSplice(
        nodeId: nodeId,
        start: 0,
        delLen: 0,
        insert: sampleText,
        nextCaret: sampleText.utf16.count
      )
      bridge.endEditing()
      return nodeId
    }

    private static func drawSampleInkStroke(
      bridge: CanvasEngineBridge,
      startX: Double,
      endX: Double,
      midY: Double
    ) {
      guard endX - startX > 40 else { return }
      bridge.setToolMode(.ink)
      bridge.selectColor(0)
      bridge.selectPenPreset(1)

      let steps = 18
      let span = endX - startX
      bridge.pointerDownUnified(x: startX, y: midY, tsMs: 300, pressure: 0.35)
      var batch: [Double] = []
      batch.reserveCapacity(steps * 4)
      for i in 1...steps {
        let t = Double(i) / Double(steps)
        let x = startX + span * t
        let y = midY + sin(t * .pi * 2.0) * 34.0 - t * 18.0
        let pressure = 0.35 + 0.50 * sin(t * .pi)
        batch.append(contentsOf: [x, y, 300.0 + Double(i) * 8.0, pressure])
      }
      bridge.pointerMoveUnifiedBatch(batch)
      let lastX = batch[batch.count - 4]
      let lastY = batch[batch.count - 3]
      bridge.pointerUpUnified(x: lastX, y: lastY, tsMs: 460, pressure: 0.30)
    }

    private static func selectAndRotateCard(
      bridge: CanvasEngineBridge,
      card: CanvasRenderedCard
    ) {
      let cx = card.screen_x + card.screen_width * 0.5
      let cy = card.screen_y + card.screen_height * 0.5
      bridge.selectPointerDown(x: cx, y: cy)
      bridge.selectPointerUp(x: cx, y: cy)

      guard let rot = bridge.selectionOverlay.rotate_handle else { return }
      let angle = 0.14  // ~8 degrees clockwise so rotation handle & box angle are crisp
      let dx = rot.x - cx
      let dy = rot.y - cy
      let nextX = cx + dx * cos(angle) - dy * sin(angle)
      let nextY = cy + dx * sin(angle) + dy * cos(angle)
      bridge.selectPointerDown(x: rot.x, y: rot.y)
      bridge.selectPointerMove(x: nextX, y: nextY)
      bridge.selectPointerUp(x: nextX, y: nextY)
    }

    private static func mockPeers(for viewport: CGSize) -> [ScreenPeerPresence] {
      let cx = Double(viewport.width) * 0.5
      let cy = Double(viewport.height) * 0.5
      let spreadX = min(220.0, Double(viewport.width) * 0.24)
      let spreadY = min(130.0, Double(viewport.height) * 0.14)
      return [
        ScreenPeerPresence(
          clientId: "shot-peer-photon",
          displayName: "photon",
          isAgent: false,
          clientKind: "web",
          screenX: cx + spreadX * 0.65,
          screenY: cy - spreadY * 0.85,
          tool: "select",
          hue: 225
        ),
        ScreenPeerPresence(
          clientId: "shot-peer-muon",
          displayName: "muon",
          isAgent: false,
          clientKind: "ipad",
          screenX: cx + spreadX * 0.45,
          screenY: cy + spreadY * 0.90,
          tool: "ink",
          hue: 150
        ),
        ScreenPeerPresence(
          clientId: "shot-peer-claude",
          displayName: "Claude",
          isAgent: true,
          clientKind: "agent",
          screenX: cx - spreadX * 0.45,
          screenY: cy + spreadY * 0.65,
          tool: "text",
          hue: 32
        ),
      ]
    }

    nonisolated private static func argumentValue(for flag: String) -> String? {
      let args = ProcessInfo.processInfo.arguments
      guard let idx = args.firstIndex(of: flag), idx + 1 < args.count else { return nil }
      let value = args[idx + 1]
      return value.isEmpty ? nil : value
    }
  }
#endif
