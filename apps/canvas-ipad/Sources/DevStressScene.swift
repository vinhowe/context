import Foundation

enum DevStressPreset: String, CaseIterable, Sendable, Equatable {
  case standard
  case mega

  static let standardBoardId = "dev:perf-stress"
  static let megaBoardId = "dev:perf-stress-mega"

  var boardId: String {
    switch self {
    case .standard: Self.standardBoardId
    case .mega: Self.megaBoardId
    }
  }

  var title: String {
    switch self {
    case .standard: "Perf Stress Benchmark (Virtual)"
    case .mega: "Mega 10x Stress Benchmark (Virtual)"
    }
  }

  static func from(boardId: String) -> DevStressPreset? {
    if boardId == standardBoardId { return .standard }
    if boardId == megaBoardId { return .mega }
    return nil
  }

  static func isVirtualBoardId(_ boardId: String) -> Bool {
    from(boardId: boardId) != nil
  }

  static func title(forBoardId boardId: String) -> String? {
    from(boardId: boardId)?.title
  }
}

struct DevStressScenePayload: Sendable {
  let snapshotJson: String
  let texts: [(id: String, text: String)]
  let nodeCount: Int
}

/// Deterministic 4-zone stress benchmark generator matching Web `dev-stress-scene.ts` (`standard` 1x and `mega` 10x).
enum DevStressSceneBuilder {
  private struct PresetSpec {
    let rows: Int
    let cols: Int
    let connectors: Int
    let mediaCount: Int
    let hdrMediaCount: Int
    let inkCount: Int
    let inkCols: Int
    let widgetCount: Int
    let widgetCols: Int
  }

  private struct MediaSlot {
    let x: Double
    let y: Double
    let w: Double
    let h: Double
    let rot: Double
  }

  private static func spec(for preset: DevStressPreset) -> PresetSpec {
    switch preset {
    case .standard:
      return PresetSpec(
        rows: 8, cols: 9, connectors: 24,
        mediaCount: 8, hdrMediaCount: 2,
        inkCount: 60, inkCols: 10,
        widgetCount: 4, widgetCols: 2
      )
    case .mega:
      return PresetSpec(
        rows: 24, cols: 24, connectors: 160,
        mediaCount: 24, hdrMediaCount: 6,
        inkCount: 300, inkCols: 25,
        widgetCount: 8, widgetCols: 4
      )
    }
  }

  private static let textSamples: [String] = [
    "# Frame Budget\nTarget **8.33ms** on 120Hz ProMotion.\n- Measure `rustPrepMs` + `gpuMs`\n- Formula: $$R = \\frac{\\sum \\max(0, \\Delta t - B)}{T}$$",
    "## Spatial Culling\nViewport frustum skips offscreen nodes.\n1. R-tree query in `O(log n)`\n2. Pack camera-relative floats\n- Check $\\alpha \\in [0, 1]$",
    "### Slug Bézier Curves\nQuadratic curves evaluated in fragment shader:\n$$B(t) = (1-t)^2 P_0 + 2(1-t)t P_1 + t^2 P_2$$",
    "## Mipmap LOD\nTrilinear sampling eliminates 4K photo aliasing during pinch-zoom.\n- Clamp base to `3072px`\n- Generate full `log2` chain",
  ]

  private static let cardFills: [[String: Double]] = [
    ["l": 0.98, "c": 0.01, "h": 90, "a": 1],
    ["l": 0.96, "c": 0.03, "h": 240, "a": 1],
    ["l": 0.96, "c": 0.03, "h": 150, "a": 1],
    ["l": 0.97, "c": 0.03, "h": 65, "a": 1],
  ]

  private static let standardMediaSlots: [MediaSlot] = [
    MediaSlot(x: 60, y: 90, w: 640, h: 360, rot: 0),
    MediaSlot(x: 740, y: 90, w: 640, h: 360, rot: 0.02),
    MediaSlot(x: 1420, y: 90, w: 760, h: 428, rot: -0.02),
    MediaSlot(x: 60, y: 500, w: 960, h: 540, rot: 0),
    MediaSlot(x: 1060, y: 540, w: 1100, h: 619, rot: 0.015),
    MediaSlot(x: 60, y: 1120, w: 680, h: 383, rot: -0.015),
    MediaSlot(x: 780, y: 1200, w: 680, h: 383, rot: 0),
    MediaSlot(x: 1500, y: 1200, w: 680, h: 383, rot: 0.02),
  ]

  static func build(preset: DevStressPreset, blobHashes: [String]) -> DevStressScenePayload {
    let cfg = spec(for: preset)
    var seq = 1
    func nextZ() -> String {
      let s = String(format: "a%05d", seq)
      seq += 1
      return s
    }

    var nodes: [[String: Any]] = []
    var texts: [(id: String, text: String)] = []

    let textBounds = appendTextZone(cfg: cfg, nextZ: nextZ, nodes: &nodes, texts: &texts)
    let mediaOriginX = textBounds.width + 120
    let mediaSize = appendMediaZone(
      preset: preset,
      cfg: cfg,
      blobHashes: blobHashes,
      originX: mediaOriginX,
      nextZ: nextZ,
      nodes: &nodes
    )
    let inkOriginY = max(textBounds.height, mediaSize.height) + 100
    let inkHeight = appendInkZone(
      cfg: cfg,
      originY: inkOriginY,
      minWidth: textBounds.width,
      nextZ: nextZ,
      nodes: &nodes
    )
    let widgetRows = Int(ceil(Double(cfg.widgetCount) / Double(cfg.widgetCols)))
    let widgetWidth = max(mediaSize.width, 60 + Double(cfg.widgetCols) * 520 + 60)
    let widgetHeight = max(inkHeight, 110 + Double(widgetRows) * 380 + 80)
    let widgetOriginX = max(mediaOriginX, textBounds.width + 120)
    appendWidgetZone(
      cfg: cfg,
      originX: widgetOriginX,
      originY: inkOriginY,
      width: widgetWidth,
      height: widgetHeight,
      nextZ: nextZ,
      nodes: &nodes
    )

    let snapshotObj: [String: Any] = [
      "type": "snapshot",
      "board_id": preset.boardId,
      "server_seq": 1,
      "nodes": nodes,
      "acked_ops": [],
    ]
    let jsonData = (try? JSONSerialization.data(withJSONObject: snapshotObj)) ?? Data()
    let json = String(data: jsonData, encoding: .utf8) ?? "{}"
    return DevStressScenePayload(snapshotJson: json, texts: texts, nodeCount: nodes.count)
  }

  private static func makeSection(
    id: String,
    title: String,
    x: Double,
    y: Double,
    width: Double,
    height: Double,
    fill: [String: Double],
    zOrder: String
  ) -> [String: Any] {
    [
      "id": id,
      "parent": NSNull(),
      "bounds": ["x": x, "y": y, "width": width, "height": height],
      "rotation_rad": 0.0,
      "z_order": zOrder,
      "kind": ["type": "section", "title": title, "fill": fill],
    ]
  }

  private static func appendTextZone(
    cfg: PresetSpec,
    nextZ: () -> String,
    nodes: inout [[String: Any]],
    texts: inout [(id: String, text: String)]
  ) -> (width: Double, height: Double) {
    let secId = "vstress-sec-text"
    let cardCount = cfg.rows * cfg.cols
    let width = 40.0 + Double(cfg.cols) * 276.0 + 36.0
    let height = 80.0 + Double(cfg.rows) * 218.0 + 36.0
    nodes.append(
      makeSection(
        id: secId,
        title: "1. Text, KaTeX & Connectors (\(cardCount) cards, \(cfg.connectors) edges)",
        x: 0, y: 0, width: width, height: height,
        fill: ["l": 0.94, "c": 0.02, "h": 250, "a": 0.55],
        zOrder: nextZ()
      )
    )
    for row in 0..<cfg.rows {
      for col in 0..<cfg.cols {
        let idx = row * cfg.cols + col
        let id = "vstress-card-\(idx)"
        nodes.append([
          "id": id,
          "parent": secId,
          "bounds": [
            "x": 40.0 + Double(col) * 276.0,
            "y": 80.0 + Double(row) * 218.0,
            "width": 256.0,
            "height": 196.0,
          ],
          "rotation_rad": 0.0,
          "z_order": nextZ(),
          "kind": [
            "type": "card",
            "text_key": "card:\(id)",
            "fill": cardFills[idx % cardFills.count],
            "style": [
              "chrome": "card",
              "sizing": "auto_height",
              "align": "left",
              "font": idx % 2 == 0 ? "sans" : "serif",
              "base_font_size": 14,
            ],
          ],
        ])
        texts.append((id: id, text: "\(textSamples[idx % textSamples.count])\n\nCard #\(idx + 1)"))
      }
    }
    return (width, height)
  }

  private static func mediaSlots(
    preset: DevStressPreset,
    cfg: PresetSpec,
    originX: Double
  ) -> (slots: [MediaSlot], width: Double, height: Double) {
    if preset == .standard {
      let shifted = standardMediaSlots.map {
        MediaSlot(x: originX + $0.x, y: $0.y, w: $0.w, h: $0.h, rot: $0.rot)
      }
      return (shifted, 2240, 1860)
    }
    let cols = 4
    let rows = Int(ceil(Double(cfg.mediaCount) / Double(cols)))
    var slots: [MediaSlot] = []
    for i in 0..<cfg.mediaCount {
      let col = i % cols
      let row = i / cols
      let rot = i % 3 == 0 ? 0.0 : (i % 3 == 1 ? 0.015 : -0.015)
      slots.append(
        MediaSlot(
          x: originX + 60.0 + Double(col) * 680.0,
          y: 90.0 + Double(row) * 400.0,
          w: 640, h: 360, rot: rot
        )
      )
    }
    return (slots, 60.0 + Double(cols) * 680.0 + 20.0, 90.0 + Double(rows) * 400.0 + 50.0)
  }

  private static func appendMediaZone(
    preset: DevStressPreset,
    cfg: PresetSpec,
    blobHashes: [String],
    originX: Double,
    nextZ: () -> String,
    nodes: inout [[String: Any]]
  ) -> (width: Double, height: Double) {
    let secId = "vstress-sec-media"
    let layout = mediaSlots(preset: preset, cfg: cfg, originX: originX)
    let hasHdr = blobHashes.count >= 3
    let sdrCount = cfg.mediaCount - cfg.hdrMediaCount
    let summary = hasHdr
      ? "\(sdrCount) SDR, \(cfg.hdrMediaCount) HDR PQ"
      : "\(blobHashes.isEmpty ? 0 : cfg.mediaCount) images"
    nodes.append(
      makeSection(
        id: secId,
        title: "2. Media & Mipmap Gallery (\(summary))",
        x: originX, y: 0, width: layout.width, height: layout.height,
        fill: ["l": 0.94, "c": 0.025, "h": 45, "a": 0.55],
        zOrder: nextZ()
      )
    )
    guard !blobHashes.isEmpty else { return (layout.width, layout.height) }
    for (i, slot) in layout.slots.enumerated() {
      let hash = (hasHdr && i >= sdrCount) ? blobHashes[2] : blobHashes[i % min(2, blobHashes.count)]
      nodes.append([
        "id": "vstress-media-\(i)",
        "parent": secId,
        "bounds": ["x": slot.x, "y": slot.y, "width": slot.w, "height": slot.h],
        "rotation_rad": slot.rot,
        "z_order": nextZ(),
        "kind": [
          "type": "media",
          "source": ["kind": "image", "blob": hash, "mime": "image/png"],
          "is_locked": false,
        ],
      ])
    }
    return (layout.width, layout.height)
  }

  private static func buildInkPoints(seed: Int) -> [[String: Any]] {
    var pts: [[String: Any]] = []
    pts.reserveCapacity(48)
    var prevX = 0.0
    var prevY = 0.0
    for step in 1...48 {
      let t = Double(step) / 48.0
      let nx = t * 210.0
      let ny = sin(t * .pi * 5.0 + Double(seed) * 0.6) * 44.0 + cos(t * .pi * 2.0) * 14.0
      pts.append([
        "dx": nx - prevX,
        "dy": ny - prevY,
        "dt_ms": 8,
        "pressure": 0.35 + 0.5 * sin(t * .pi),
        "tilt_x": 0.0,
        "tilt_y": 0.0,
      ])
      prevX = nx
      prevY = ny
    }
    return pts
  }

  private static func appendInkZone(
    cfg: PresetSpec,
    originY: Double,
    minWidth: Double,
    nextZ: () -> String,
    nodes: inout [[String: Any]]
  ) -> Double {
    let secId = "vstress-sec-ink"
    let inkRows = Int(ceil(Double(cfg.inkCount) / Double(cfg.inkCols)))
    let width = max(minWidth, 80.0 + Double(cfg.inkCols) * 242.0 + 60.0)
    let height = 110.0 + Double(inkRows) * 185.0 + 20.0
    nodes.append(
      makeSection(
        id: secId,
        title: "3. Dense & Translucent Ink (\(cfg.inkCount) strokes)",
        x: 0, y: originY, width: width, height: height,
        fill: ["l": 0.94, "c": 0.025, "h": 155, "a": 0.55],
        zOrder: nextZ()
      )
    )
    for i in 0..<cfg.inkCount {
      let ox = 80.0 + Double(i % cfg.inkCols) * 242.0
      let oy = originY + 110.0 + Double(i / cfg.inkCols) * 185.0
      let translucent = i % 2 == 1
      nodes.append([
        "id": "vstress-ink-\(i)",
        "parent": secId,
        "bounds": ["x": ox, "y": oy - 62.0, "width": 214.0, "height": 124.0],
        "rotation_rad": 0.0,
        "z_order": nextZ(),
        "kind": [
          "type": "ink",
          "origin": ["x": ox, "y": oy],
          "created_at_ms": 1_700_000_000_000 + i,
          "color": [
            "l": translucent ? 0.62 : 0.32,
            "c": 0.17,
            "h": Double((i * 29) % 360),
            "a": translucent ? 0.45 : 1.0,
          ],
          "base_width": translucent ? 10.0 : 3.5,
          "points": buildInkPoints(seed: i),
        ],
      ])
    }
    return height
  }

  private static func appendWidgetZone(
    cfg: PresetSpec,
    originX: Double,
    originY: Double,
    width: Double,
    height: Double,
    nextZ: () -> String,
    nodes: inout [[String: Any]]
  ) {
    let secId = "vstress-sec-widgets"
    nodes.append(
      makeSection(
        id: secId,
        title: "4. Live HTML Widgets (\(cfg.widgetCount) interactive, Z-Split)",
        x: originX, y: originY, width: width, height: height,
        fill: ["l": 0.94, "c": 0.025, "h": 310, "a": 0.55],
        zOrder: nextZ()
      )
    )
    let cardCount = cfg.rows * cfg.cols
    let stride = max(1, cardCount / cfg.connectors)
    for i in 0..<cfg.connectors {
      let a = (i * stride) % max(1, cardCount - 1)
      let b = min(cardCount - 1, a + 1)
      var kind: [String: Any] = [
        "type": "connector",
        "start": ["kind": "bound", "node_id": "vstress-card-\(a)", "anchor": ["x": 1.0, "y": 0.5]],
        "end": ["kind": "bound", "node_id": "vstress-card-\(b)", "anchor": ["x": 0.0, "y": 0.5]],
        "color": ["l": 0.48, "c": 0.12, "h": Double((i * 37) % 360), "a": 0.9],
        "width": 2.5,
        "start_cap": "none",
        "end_cap": "arrow",
      ]
      if i % 4 == 0 { kind["label"] = "edge \(i + 1)" }
      nodes.append([
        "id": "vstress-conn-\(i)",
        "parent": NSNull(),
        "bounds": ["x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0],
        "rotation_rad": 0.0,
        "z_order": nextZ(),
        "kind": kind,
      ])
    }
    for i in 0..<cfg.widgetCount {
      let hue = 210 + i * 35
      let html =
        "<!doctype html><html><body style=\"margin:0;padding:16px;font:13px/1.4 -apple-system,system-ui;background:oklch(0.97 0.02 \(hue));color:#18181b\">"
        + "<h3 style=\"margin:0 0 8px\">Stress Widget #\(i + 1)</h3>"
        + "<p style=\"margin:0 0 10px;opacity:.75\">Virtual perf widget (resets on open)</p>"
        + "<button id=\"b\" style=\"padding:6px 12px;border-radius:6px;border:1px solid #d4d4d8;background:#fff\">Clicks: 0</button>"
        + "<script>let n=0;const b=document.getElementById('b');b.onclick=()=>{b.textContent='Clicks: '+(++n)};</script></body></html>"
      nodes.append([
        "id": "vstress-widget-\(i)",
        "parent": secId,
        "bounds": [
          "x": originX + 60.0 + Double(i % cfg.widgetCols) * 520.0,
          "y": originY + 110.0 + Double(i / cfg.widgetCols) * 380.0,
          "width": 480.0,
          "height": 340.0,
        ],
        "rotation_rad": 0.0,
        "z_order": nextZ(),
        "kind": [
          "type": "widget",
          "bundle_id": "dev.perf.widget.\(i)",
          "state_json": "{\"clicks\":0,\"idx\":\(i)}",
          "title": "Stress Widget #\(i + 1)",
          "html": html,
          "summary": "Perf stress HTML widget #\(i + 1)",
        ],
      ])
    }
  }
}
