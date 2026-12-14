#if DEBUG
  import Foundation
  import SwiftUI
  import UIKit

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
  ///   -shot-scene <default|empty|peers|selection|palette|review|editing|slug-math|media-lock|media-pdf>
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
      case editing
      case slugMath = "slug-math"
      case mediaLock = "media-lock"
      case mediaPdf = "media-pdf"
      case stress
      case widgetZoom = "widget-zoom"
      case comments
    }

    nonisolated private static let dockDefaultsKey = "canvas.toolbarDockEdge"
    private static var hasApplied = false

    nonisolated static var requestedScene: Scene? {
      argumentValue(for: "-shot-scene").flatMap { Scene(rawValue: $0.lowercased()) }
    }

    nonisolated static var paletteQuery: String? { argumentValue(for: "-shot-query") }

    nonisolated static var requestedDockEdge: String? {
      argumentValue(for: "-shot-dock").flatMap { ToolbarDockEdge(rawValue: $0.lowercased())?.rawValue }
    }

    nonisolated static var isOfflineRequested: Bool {
      ProcessInfo.processInfo.arguments.contains("-shot-offline")
        || ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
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
    ) async {
      guard !hasApplied, let scene = requestedScene else { return }
      guard viewport.width >= 200, viewport.height >= 200 else { return }
      hasApplied = true

      switch scene {
      case .empty: bridge.setToolMode(.select)
      case .default: populateSampleBoard(bridge: bridge, viewport: viewport, selectCard: false)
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
        review.isSheetOpen = true
      case .editing:
        populateSampleBoard(bridge: bridge, viewport: viewport, selectCard: false)
        if let card = bridge.inspectViewport()?.cards.first {
          _ = bridge.beginEditing(
            atX: card.left + card.width * 0.5,
            y: card.top + card.height * 0.5
          )
        }
      case .slugMath: populateSlugMathBoard(bridge: bridge, viewport: viewport)
      case .mediaLock: populateMediaLockBoard(bridge: bridge, viewport: viewport)
      case .mediaPdf: await populateMediaPdfBoard(bridge: bridge, viewport: viewport)
      case .stress: await populateStressBoard(bridge: bridge, viewport: viewport)
      case .widgetZoom: await populateWidgetZoomBoard(bridge: bridge, viewport: viewport)
      case .comments: populateCommentsBoard(bridge: bridge, viewport: viewport)
      }

      if let raw = argumentValue(for: "-shot-tool"), let tool = CanvasToolMode(cliName: raw) {
        bridge.setToolMode(tool)
      }

      _ = bridge.prepareFrame(viewportW: Double(viewport.width), viewportH: Double(viewport.height))
      bridge.onNeedsRedraw?()
    }

    private static func populateCommentsBoard(
      bridge: CanvasEngineBridge,
      viewport: CGSize
    ) {
      populateSampleBoard(bridge: bridge, viewport: viewport, selectCard: false)
      let w = Double(viewport.width)
      let h = Double(viewport.height)
      let card = bridge.inspectViewport()?.cards.first
      let pinX = card.map { $0.left + $0.width * 0.85 } ?? (w * 0.36)
      let pinY = card.map { $0.top + $0.height * 0.25 } ?? (h * 0.36)

      let firstId = bridge.createComment(
        atX: pinX,
        y: pinY,
        body: "Love the concentric radius here. Should we tighten the header spacing?"
      )
      if let firstId {
        _ = bridge.replyComment(nodeId: firstId, body: "Yes, let us bring it down by 4pt and test on iPad.")
        if let rootMsgId = bridge.activeCommentThread?.messages.first?.id
          ?? bridge.ffi?.call("comment_thread", ["node_id": firstId], as: CanvasCommentThread.self)?.messages.first?.id
        {
          _ = bridge.toggleCommentReaction(nodeId: firstId, messageId: rootMsgId, emoji: "👍")
        }
      }
      _ = bridge.createComment(
        atX: max(120, pinX - 210),
        y: min(h - 180, pinY + 210),
        body: "Double-check dark mode contrast on this stroke."
      )
      if let firstId {
        bridge.openCommentThread(nodeId: firstId, focusCamera: false)
      }
      bridge.setToolMode(.comment)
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
      _ = bridge.prepareFrame(viewportW: w, viewportH: h)

      if selectCard,
        let cardId,
        let card = bridge.inspectViewport()?.cards.first(where: { $0.id == cardId })
      {
        selectAndRotateCard(bridge: bridge, card: card)
      } else {
        bridge.pointerDownUnified(x: 24, y: 24, tsMs: 500, pressure: 0.5)
        bridge.pointerUpUnified(x: 24, y: 24, tsMs: 510, pressure: 0.5)
      }
    }

    private static func populateSlugMathBoard(
      bridge: CanvasEngineBridge,
      viewport: CGSize
    ) {
      let w = Double(viewport.width)
      let h = Double(viewport.height)
      let leftX = max(210.0, w * 0.31)
      let rightX = min(w - 210.0, w * 0.70)
      let centerY = h * 0.48

      bridge.createCardCentered(viewportW: leftX * 2.0, viewportH: centerY * 2.0)
      if let mathId = bridge.editSession?.node_id {
        let mathText = """
        # Slug GPU Math

        Inline $E = mc^2$ and radical $\\sqrt{\\frac{a^2 + b^2}{c}}$

        $$\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}$$

        $$\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}$$

        Fallback $\\frac{1}{$
        """
        bridge.applyTextSplice(
          nodeId: mathId,
          start: 0,
          delLen: 0,
          insert: mathText,
          nextCaret: mathText.utf16.count
        )
        bridge.endEditing()
      }

      bridge.createCardCentered(viewportW: rightX * 2.0, viewportH: centerY * 2.0)
      if let voiceId = bridge.editSession?.node_id {
        let voiceText = """
        # Voice & Code

        Proportional prose with **bold** and *italic* runs.

        Inline `slug_winding(p)` kernel.

        - KaTeX OFL vector paths
        - Metal 120Hz single pass
        """
        bridge.applyTextSplice(
          nodeId: voiceId,
          start: 0,
          delLen: 0,
          insert: voiceText,
          nextCaret: voiceText.utf16.count
        )
        bridge.setSelectionFont("sans")
        bridge.endEditing()
      }

      bridge.setToolMode(.select)
      bridge.pointerDownUnified(x: 24, y: 24, tsMs: 500, pressure: 0.5)
      bridge.pointerUpUnified(x: 24, y: 24, tsMs: 510, pressure: 0.5)
    }

    private static func populateMediaLockBoard(
      bridge: CanvasEngineBridge,
      viewport: CGSize
    ) {
      let sha = String(repeating: "a", count: 64)
      _ = bridge.createMedia(
        items: [
          CanvasMediaCreateItem(
            source: .image(blob: sha, mime: "image/png"),
            width: 320,
            height: 240
          )
        ],
        screenPoint: CGPoint(x: viewport.width * 0.5, y: viewport.height * 0.48),
        selectCreated: true
      )
      bridge.setToolMode(.select)
    }

    private static func populateMediaPdfBoard(
      bridge: CanvasEngineBridge,
      viewport: CGSize
    ) async {
      let pngData = makeSamplePngData()
      let pdfData = makeSamplePdfData()
      let pngSha = BlobCache.sha256Hex(pngData)
      let pdfSha = BlobCache.sha256Hex(pdfData)
      let widgetSnapshotUrl = makeSampleWidgetSnapshotDataUrl()

      _ = await BlobCache.shared.putLocal(sha256: pngSha, data: pngData)
      _ = await BlobCache.shared.putLocal(sha256: pdfSha, data: pdfData)

      let w = Double(viewport.width)
      let h = Double(viewport.height)
      let sidePad = max(36.0, w * 0.045)
      let topMargin = 108.0
      let bottomMargin = 128.0
      let safeW = max(320.0, w - sidePad * 2.0)
      let safeH = max(240.0, h - topMargin - bottomMargin)

      let secW = min(840.0, safeW)
      let secH = min(460.0, safeH)
      let secX = (w - secW) * 0.5
      let secY = topMargin + (safeH - secH) * 0.5

      let innerPad = 24.0
      let colGap = 20.0
      let availW = max(240.0, secW - innerPad * 2.0 - colGap * 2.0)
      let availH = max(160.0, secH - innerPad * 2.0)

      let pdfW = min(280.0, availW * 0.38)
      let pdfH = min(availH, pdfW * (792.0 / 600.0))
      let pdfActualW = min(pdfW, pdfH * (600.0 / 792.0))
      let pdfX = (w - pdfActualW) * 0.5
      let pdfY = secY + (secH - pdfH) * 0.5

      let sideMaxW = max(80.0, pdfX - (secX + innerPad) - colGap)
      let imgW = min(210.0, sideMaxW)
      let imgH = min(availH, imgW * 0.75)
      let imgX = pdfX - colGap - imgW
      let imgY = secY + (secH - imgH) * 0.5

      let rightMaxW = max(80.0, (secX + secW - innerPad) - (pdfX + pdfActualW + colGap))
      let widW = min(210.0, rightMaxW)
      let widH = min(availH, widW * 0.80)
      let widX = pdfX + pdfActualW + colGap
      let widY = secY + (secH - widH) * 0.5

      let inkOriginX = pdfX + pdfActualW * 0.16
      let inkOriginY = pdfY + pdfH * 0.42
      let inkSpanX = pdfActualW * 0.68
      var inkPoints: [[String: Any]] = [
        ["dx": 0.0, "dy": 0.0, "dt_ms": 0, "pressure": 0.55, "tilt_x": 0.0, "tilt_y": 0.0]
      ]
      var lastX = inkOriginX
      var lastY = inkOriginY
      var minInkX = inkOriginX
      var maxInkX = inkOriginX
      var minInkY = inkOriginY
      var maxInkY = inkOriginY
      let steps = 12
      for idx in 1...steps {
        let t = Double(idx) / Double(steps)
        let nextX = inkOriginX + inkSpanX * t
        let nextY = inkOriginY + sin(t * .pi * 2.0) * 18.0 - t * 10.0
        inkPoints.append([
          "dx": nextX - lastX,
          "dy": nextY - lastY,
          "dt_ms": 8,
          "pressure": 0.55 + 0.25 * sin(t * .pi),
          "tilt_x": 0.0,
          "tilt_y": 0.0,
        ])
        lastX = nextX
        lastY = nextY
        minInkX = min(minInkX, nextX)
        maxInkX = max(maxInkX, nextX)
        minInkY = min(minInkY, nextY)
        maxInkY = max(maxInkY, nextY)
      }

      let secNode: [String: Any] = [
        "id": "shot-media-sec",
        "parent": NSNull(),
        "bounds": ["x": secX, "y": secY, "width": secW, "height": secH],
        "rotation_rad": 0.0,
        "z_order": "a000001",
        "kind": [
          "type": "section",
          "title": "Media & PDF",
          "fill": ["l": 0.72, "c": 0.06, "h": 245.0, "a": 0.16],
        ],
      ]

      let imgNode: [String: Any] = [
        "id": "shot-media-img",
        "parent": NSNull(),
        "bounds": ["x": imgX, "y": imgY, "width": imgW, "height": imgH],
        "rotation_rad": 0.0,
        "z_order": "a000002",
        "kind": [
          "type": "media",
          "source": ["kind": "image", "blob": pngSha, "mime": "image/png"],
          "is_locked": false,
        ],
      ]

      let pdf0Node: [String: Any] = [
        "id": "shot-media-pdf-0",
        "parent": NSNull(),
        "bounds": ["x": pdfX, "y": pdfY, "width": pdfActualW, "height": pdfH],
        "rotation_rad": 0.0,
        "z_order": "a000003",
        "kind": [
          "type": "media",
          "source": ["kind": "pdf_page", "blob": pdfSha, "page_index": 0],
          "is_locked": true,
        ],
      ]

      let inkNode: [String: Any] = [
        "id": "shot-media-ink",
        "parent": NSNull(),
        "bounds": [
          "x": minInkX - 4.0,
          "y": minInkY - 4.0,
          "width": max(8.0, maxInkX - minInkX + 8.0),
          "height": max(8.0, maxInkY - minInkY + 8.0),
        ],
        "rotation_rad": 0.0,
        "z_order": "a000004",
        "kind": [
          "type": "ink",
          "origin": ["x": inkOriginX, "y": inkOriginY],
          "created_at_ms": 1000,
          "color": ["l": 0.56, "c": 0.21, "h": 26.0, "a": 1.0],
          "base_width": 4.0,
          "points": inkPoints,
        ],
      ]

      let widgetNode: [String: Any] = [
        "id": "shot-media-widget",
        "parent": NSNull(),
        "bounds": ["x": widX, "y": widY, "width": widW, "height": widH],
        "rotation_rad": 0.0,
        "z_order": "a000005",
        "kind": [
          "type": "widget",
          "bundle_id": "demo.metrics",
          "state_json": "{\"score\":98}",
          "title": "Metrics Snapshot",
          "snapshot_data_url": widgetSnapshotUrl,
          "summary": "98.4% pass",
        ],
      ]

      let pdf1Node: [String: Any] = [
        "id": "shot-media-pdf-1",
        "parent": NSNull(),
        "bounds": ["x": pdfX, "y": h + 1600.0, "width": pdfActualW, "height": pdfH],
        "rotation_rad": 0.0,
        "z_order": "a000006",
        "kind": [
          "type": "media",
          "source": ["kind": "pdf_page", "blob": pdfSha, "page_index": 1],
          "is_locked": false,
        ],
      ]

      let command: [String: Any] = [
        "cmd": "replace_nodes",
        "remove": [] as [String],
        "insert": [secNode, imgNode, pdf0Node, inkNode, widgetNode, pdf1Node],
        "agent_turn": NSNull(),
      ]
      if let jsonData = try? JSONSerialization.data(withJSONObject: command),
        let jsonStr = String(data: jsonData, encoding: .utf8)
      {
        _ = bridge.dispatchJson(jsonStr)
      }
      bridge.setToolMode(.select)
    }

    private static func makeSamplePngData() -> Data {
      let size = CGSize(width: 240, height: 180)
      let format = UIGraphicsImageRendererFormat()
      format.scale = 1.0
      format.opaque = true
      format.preferredRange = .standard
      let renderer = UIGraphicsImageRenderer(size: size, format: format)
      let image = renderer.image { ctx in
        let cg = ctx.cgContext
        cg.setFillColor(UIColor(red: 0.14, green: 0.24, blue: 0.42, alpha: 1.0).cgColor)
        cg.fill(CGRect(origin: .zero, size: size))

        cg.setFillColor(UIColor(red: 0.96, green: 0.72, blue: 0.30, alpha: 1.0).cgColor)
        cg.fillEllipse(in: CGRect(x: 162, y: 24, width: 42, height: 42))

        cg.setFillColor(UIColor(red: 0.22, green: 0.56, blue: 0.64, alpha: 1.0).cgColor)
        cg.move(to: CGPoint(x: 0, y: 180))
        cg.addLine(to: CGPoint(x: 0, y: 120))
        cg.addLine(to: CGPoint(x: 78, y: 74))
        cg.addLine(to: CGPoint(x: 146, y: 124))
        cg.addLine(to: CGPoint(x: 204, y: 86))
        cg.addLine(to: CGPoint(x: 240, y: 112))
        cg.addLine(to: CGPoint(x: 240, y: 180))
        cg.closePath()
        cg.fillPath()
      }
      return image.pngData() ?? Data()
    }

    private static func makeSamplePdfData() -> Data {
      let pageBounds = CGRect(x: 0, y: 0, width: 600, height: 792)
      let renderer = UIGraphicsPDFRenderer(bounds: pageBounds)
      return renderer.pdfData { ctx in
        ctx.beginPage()
        let cg = ctx.cgContext
        cg.setFillColor(UIColor.white.cgColor)
        cg.fill(pageBounds)

        let titleAttrs: [NSAttributedString.Key: Any] = [
          .font: UIFont.systemFont(ofSize: 28, weight: .bold),
          .foregroundColor: UIColor(white: 0.12, alpha: 1.0),
        ]
        NSString(string: "Canvas Architecture Spec").draw(at: CGPoint(x: 48, y: 54), withAttributes: titleAttrs)

        let subAttrs: [NSAttributedString.Key: Any] = [
          .font: UIFont.systemFont(ofSize: 16, weight: .medium),
          .foregroundColor: UIColor(white: 0.38, alpha: 1.0),
        ]
        NSString(string: "Page 1: Locked PDF Surface & Ink Overlay").draw(
          at: CGPoint(x: 48, y: 94),
          withAttributes: subAttrs
        )

        cg.setStrokeColor(UIColor(white: 0.84, alpha: 1.0).cgColor)
        cg.setLineWidth(2)
        cg.move(to: CGPoint(x: 48, y: 132))
        cg.addLine(to: CGPoint(x: 552, y: 132))
        cg.strokePath()

        cg.setFillColor(UIColor(red: 0.94, green: 0.96, blue: 0.99, alpha: 1.0).cgColor)
        cg.fill(CGRect(x: 48, y: 168, width: 504, height: 220))
        cg.setStrokeColor(UIColor(red: 0.72, green: 0.80, blue: 0.92, alpha: 1.0).cgColor)
        cg.stroke(CGRect(x: 48, y: 168, width: 504, height: 220))

        for line in 0..<6 {
          let y = 436.0 + Double(line) * 38.0
          let lineW = line == 5 ? 320.0 : 504.0
          cg.setFillColor(UIColor(white: 0.88, alpha: 1.0).cgColor)
          cg.fill(CGRect(x: 48, y: y, width: lineW, height: 14))
        }

        ctx.beginPage()
        cg.setFillColor(UIColor.white.cgColor)
        cg.fill(pageBounds)
        NSString(string: "Appendix: Page 2").draw(at: CGPoint(x: 48, y: 54), withAttributes: titleAttrs)
        cg.setFillColor(UIColor(white: 0.90, alpha: 1.0).cgColor)
        cg.fill(CGRect(x: 48, y: 120, width: 504, height: 320))
      }
    }

    private static func makeSampleWidgetSnapshotDataUrl() -> String {
      let size = CGSize(width: 220, height: 176)
      let format = UIGraphicsImageRendererFormat()
      format.scale = 1.0
      format.opaque = true
      format.preferredRange = .standard
      let renderer = UIGraphicsImageRenderer(size: size, format: format)
      let image = renderer.image { ctx in
        let cg = ctx.cgContext
        cg.setFillColor(UIColor(red: 0.97, green: 0.98, blue: 0.99, alpha: 1.0).cgColor)
        cg.fill(CGRect(origin: .zero, size: size))

        let headAttrs: [NSAttributedString.Key: Any] = [
          .font: UIFont.systemFont(ofSize: 15, weight: .semibold),
          .foregroundColor: UIColor(white: 0.14, alpha: 1.0),
        ]
        NSString(string: "Metrics Snapshot").draw(at: CGPoint(x: 16, y: 14), withAttributes: headAttrs)

        let heights: [CGFloat] = [44, 72, 58, 92, 82]
        for (idx, barH) in heights.enumerated() {
          let x = 22.0 + CGFloat(idx) * 36.0
          let y = 148.0 - barH
          cg.setFillColor(UIColor(red: 0.18, green: 0.49, blue: 0.86, alpha: 1.0).cgColor)
          cg.fill(CGRect(x: x, y: y, width: 22, height: barH))
        }
      }
      let data = image.pngData() ?? Data()
      return "data:image/png;base64,\(data.base64EncodedString())"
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
      _ = bridge.prepareFrame(viewportW: Double(viewport.width), viewportH: Double(viewport.height))
      if let section = bridge.inspectViewport()?.sections.first {
        bridge.setSectionTitle(nodeId: section.id, title: "Workspace Notes")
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
      card: CanvasInspectCard
    ) {
      let cx = card.left + card.width * 0.5
      let cy = card.top + card.height * 0.5
      bridge.pointerDownUnified(x: cx, y: cy, tsMs: 500, pressure: 0.5)
      bridge.pointerUpUnified(x: cx, y: cy, tsMs: 510, pressure: 0.5)

      guard let rot = bridge.selectionOverlay.rotate_handle else { return }
      let angle = 0.14  // ~8 degrees clockwise so rotation handle & box angle are crisp
      let dx = rot.x - cx
      let dy = rot.y - cy
      let nextX = cx + dx * cos(angle) - dy * sin(angle)
      let nextY = cy + dx * sin(angle) + dy * cos(angle)
      bridge.pointerDownUnified(x: rot.x, y: rot.y, tsMs: 520, pressure: 0.5)
      bridge.pointerMoveUnifiedBatch([nextX, nextY, 530, 0.5])
      bridge.pointerUpUnified(x: nextX, y: nextY, tsMs: 540, pressure: 0.5)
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
