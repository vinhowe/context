#if DEBUG
  import CoreGraphics
  import Foundation

  extension DebugShotScenario {
    static func populateStressBoard(bridge: CanvasEngineBridge, viewport: CGSize) async {
      await DevStressBoard.hydrate(bridge: bridge, preset: .standard)
      bridge.setToolMode(.select)
      // Frame Zone 1 (Text/KaTeX) + Zone 2 (Media & HDR PQ) + Zone 3 (Ink) + Zone 4 (Live Widgets).
      bridge.pan(dx: -120, dy: -80)
      bridge.zoom(anchorX: 0, anchorY: 0, factor: 0.24)
    }

    static func populateWidgetZoomBoard(bridge: CanvasEngineBridge, viewport: CGSize) async {
      let html = """
      <style>
        *{box-sizing:border-box;margin:0;padding:0}
        body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#fafafa;color:#111;width:960px;height:640px;display:flex;align-items:center;justify-content:center;border:1px solid #d4d4d8;background-image:linear-gradient(to right,#e4e4e7 0.5px,transparent 0.5px),linear-gradient(to bottom,#e4e4e7 0.5px,transparent 0.5px);background-size:16px 16px}
        .card{background:#fff;border:0.5px solid #d4d4d8;border-radius:6px;padding:10px;box-shadow:0 1px 2px rgba(0,0,0,0.06);width:152px}
        h1{font-size:9px;font-weight:700;letter-spacing:-0.01em;margin-bottom:4px;line-height:1.2}
        p{font-size:5.5px;line-height:1.45;color:#3f3f46;margin-bottom:6px}
        .micro{font-size:4px;line-height:1.4;color:#52525b;border-top:0.5px solid #e4e4e7;padding-top:4px}
        .badge{display:inline-block;font-size:4.5px;font-weight:600;padding:1.5px 4px;border-radius:99px;background:#18181b;color:#fff;margin-bottom:5px}
        svg{width:100%;height:32px;display:block;margin:5px 0}
      </style>
      <div class="card">
        <span class="badge">DEEP ZOOM 6x LIVE TILE</span>
        <h1>Viewport-Clipped Metal Widget Slice</h1>
        <p>At 600% zoom, this 960x640 HTML widget spans 5760x3840 pt on screen. Only the visible sub-rect is snapshotted at Retina scale and UV-remapped onto the resting Metal quad.</p>
        <svg viewBox="0 0 400 56" xmlns="http://www.w3.org/2000/svg">
          <path d="M8 46 Q 90 6, 190 28 T 392 12" fill="none" stroke="#2563eb" stroke-width="1.5"/>
          <circle cx="190" cy="28" r="4" fill="#2563eb"/>
          <text x="200" y="31" font-size="8" fill="#18181b">u0..u1 sub-rect UV remap</text>
          <line x1="8" y1="50" x2="392" y2="50" stroke="#a1a1aa" stroke-width="0.5"/>
        </svg>
        <div class="micro">6px micro-copy calibration: Sphinx of black quartz, judge my vow 0123456789. Crisp hairlines and vector curves confirm live clipped tile resolution rather than a 1x static snapshot.</div>
      </div>
      """
      let node: [String: Any] = [
        "id": "shot-deep-zoom-widget",
        "parent": NSNull(),
        "bounds": ["x": 80.0, "y": 60.0, "width": 960.0, "height": 640.0],
        "rotation_rad": 0.0,
        "z_order": "a00001",
        "kind": [
          "type": "widget",
          "bundle_id": "dev/deep-zoom-calibration",
          "title": "Deep Zoom Calibration",
          "html": html,
          "state_json": "{}",
          "summary": "Deep zoom calibration widget",
        ],
      ]
      let snap: [String: Any] = [
        "type": "snapshot",
        "board_id": "shot-widget-zoom",
        "server_seq": 1,
        "nodes": [node],
        "acked_ops": [],
      ]
      if let data = try? JSONSerialization.data(withJSONObject: snap),
        let json = String(data: data, encoding: .utf8)
      {
        _ = bridge.receiveSyncMsg(json)
        _ = bridge.drainSyncOutbox()
      }
      bridge.setToolMode(.select)
      let widgetCenterX = 80.0 + 480.0
      let widgetCenterY = 60.0 + 320.0
      let vpCenterX = Double(viewport.width) * 0.5
      let vpCenterY = Double(viewport.height) * 0.5
      bridge.pan(dx: vpCenterX - widgetCenterX, dy: vpCenterY - widgetCenterY)
      bridge.zoom(anchorX: vpCenterX, anchorY: vpCenterY, factor: 6.0)
    }
  }
#endif
