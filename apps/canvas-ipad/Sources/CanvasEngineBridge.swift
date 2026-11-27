import Foundation
import GameController
import Observation
import SwiftUI
import UIKit

enum CanvasToolMode: UInt8, Sendable {
  case select = 0
  case ink = 1
  case eraser = 2
}

enum CanvasEraserMode: UInt8, Sendable {
  case vectorSplit = 0
  case wholeStroke = 1
}

/// Mirror of Rust `canvas_engine::ActionDescriptor` returned by `canvas_search_actions_json`.
struct CanvasActionDescriptor: Codable, Identifiable, Equatable, Sendable {
  let id: String
  let copy_id: String
  let fallback_title: String
  let category: String
  let shortcut: String?
  let enabled: Bool
  let disabled_reason_copy_id: String?
  let ui_key_input: String?
  let ui_key_mods: UInt8
}

/// Perceptual OKLCH color matching `canvas_math::Oklch` and `Shaders.metal`.
struct OklchColor: Equatable, Hashable, Sendable {
  var l: Float
  var c: Float
  var h: Float

  var swiftUIColor: Color {
    let rad = h * 0.01745329252
    let a = c * cos(rad)
    let b = c * sin(rad)
    let l_ = l + 0.39633778 * a + 0.21580376 * b
    let m_ = l - 0.10556135 * a - 0.06385417 * b
    let s_ = l - 0.08948418 * a - 1.2914855 * b
    let l3 = l_ * l_ * l_
    let m3 = m_ * m_ * m_
    let s3 = s_ * s_ * s_
    let rLin = 4.0767417 * l3 - 3.3077116 * m3 + 0.23096994 * s3
    let gLin = -1.268438 * l3 + 2.6097574 * m3 - 0.34131938 * s3
    let bLin = -0.0041960863 * l3 - 0.7034186 * m3 + 1.7076147 * s3
    return Color(
      .sRGB,
      red: Double(Self.linearToSrgb(rLin)),
      green: Double(Self.linearToSrgb(gLin)),
      blue: Double(Self.linearToSrgb(bLin)),
      opacity: 1.0
    )
  }

  static func fromUIColor(_ uiColor: UIColor) -> OklchColor {
    var r: CGFloat = 0
    var g: CGFloat = 0
    var b: CGFloat = 0
    var a: CGFloat = 1
    uiColor.getRed(&r, green: &g, blue: &b, alpha: &a)
    let rLin = srgbToLinear(Float(r))
    let gLin = srgbToLinear(Float(g))
    let bLin = srgbToLinear(Float(b))
    let l = cbrtf(max(0, 0.41222147 * rLin + 0.53633254 * gLin + 0.051445993 * bLin))
    let m = cbrtf(max(0, 0.2119035 * rLin + 0.68069955 * gLin + 0.10739696 * bLin))
    let s = cbrtf(max(0, 0.08830246 * rLin + 0.28171884 * gLin + 0.6299787 * bLin))
    let okL = 0.21045426 * l + 0.7936178 * m - 0.004072047 * s
    let okA = 1.9779985 * l - 2.4285922 * m + 0.4505937 * s
    let okB = 0.025904037 * l + 0.78277177 * m - 0.80867577 * s
    let chroma = hypot(okA, okB)
    var hue = atan2(okB, okA) * 57.2957795
    if hue < 0 { hue += 360 }
    return OklchColor(l: max(0, min(1, okL)), c: max(0, min(0.4, chroma)), h: hue)
  }

  private static func linearToSrgb(_ v: Float) -> Float {
    let clamped = max(0, min(1, v))
    return clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * pow(clamped, 1.0 / 2.4) - 0.055
  }

  private static func srgbToLinear(_ v: Float) -> Float {
    let clamped = max(0, min(1, v))
    return clamped <= 0.04045 ? clamped / 12.92 : pow((clamped + 0.055) / 1.055, 2.4)
  }
}

/// Safe Swift wrapper around the headless Rust `CanvasHandle` (`crates/canvas-ffi`).
@MainActor
@Observable
final class CanvasEngineBridge {
  @ObservationIgnored nonisolated(unsafe) private let handle: OpaquePointer?
  @ObservationIgnored var onNeedsRedraw: (@MainActor () -> Void)?
  @ObservationIgnored private var kbObservers: [NSObjectProtocol] = []
  @ObservationIgnored private var syncClient: CanvasSyncClient?
  @ObservationIgnored private var lastPresenceStepTime: CFTimeInterval = CACurrentMediaTime()
  @ObservationIgnored private var lastPresenceSendTime: CFTimeInterval = 0
  let boardId: String

  var toolMode: CanvasToolMode = .select
  var syncStatus: CanvasSyncStatus = .offline
  var remotePeers: [ScreenPeerPresence] = []
  var renderedCards: [CanvasRenderedCard] = []
  var editSession: CanvasEditSession? = nil
  var eraserMode: CanvasEraserMode = .vectorSplit
  var penPresets: [Float] = [2.0, 4.0, 8.0]
  var activePenPreset: Int = 1
  var eraserPresets: [Float] = [8.0, 16.0, 32.0]
  var activeEraserPreset: Int = 1
  var colors: [OklchColor] = [
    OklchColor(l: 0.62, c: 0.19, h: 255.0),
    OklchColor(l: 0.54, c: 0.0, h: 0.0),
    OklchColor(l: 0.62, c: 0.21, h: 25.0),
    OklchColor(l: 0.64, c: 0.17, h: 155.0),
    OklchColor(l: 0.74, c: 0.16, h: 78.0),
  ]
  var activeColorIndex: Int = 0

  var isPaletteOpen: Bool = false
  var isSpacePanning: Bool = false
  var hasHardwareKeyboard: Bool = GCKeyboard.coalesced != nil

  var zoomPercent: Int = 100
  var nodeCount: Int = 0
  var canUndo: Bool = false
  var canRedo: Bool = false
  var fps: Int = 120
  var rustPrepMs: Double = 0.0
  var isIdle: Bool = false

  init(boardId: String = "home") {
    self.boardId = boardId
    handle = boardId.withCString { canvas_create($0) }
    let nc = NotificationCenter.default
    kbObservers.append(
      nc.addObserver(forName: .GCKeyboardDidConnect, object: nil, queue: .main) { [weak self] _ in
        Task { @MainActor in self?.hasHardwareKeyboard = true }
      }
    )
    kbObservers.append(
      nc.addObserver(forName: .GCKeyboardDidDisconnect, object: nil, queue: .main) { [weak self] _ in
        Task { @MainActor in self?.hasHardwareKeyboard = GCKeyboard.coalesced != nil }
      }
    )
    let client = CanvasSyncClient(bridge: self)
    syncClient = client
    client.start()
  }

  // MARK: - Authoritative Sync & Presence

  func setClientIdentity(clientId: String, displayName: String) {
    guard let h = handle else { return }
    clientId.withCString { cid in
      displayName.withCString { name in
        canvas_set_client_identity(h, cid, name)
      }
    }
  }

  func syncConnected() {
    if let h = handle { canvas_sync_connected(h) }
  }

  func syncDisconnected() {
    if let h = handle { canvas_sync_disconnected(h) }
  }

  func drainSyncOutbox() -> [String] {
    guard let h = handle, let ptr = canvas_drain_sync_outbox_json(h) else { return [] }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8),
      let array = try? JSONSerialization.jsonObject(with: data) as? [Any]
    else { return [] }
    return array.compactMap { item in
      guard let itemData = try? JSONSerialization.data(withJSONObject: item),
        let str = String(data: itemData, encoding: .utf8)
      else { return nil }
      return str
    }
  }

  func receiveSyncMsg(_ raw: String) -> Bool {
    guard let h = handle else { return false }
    return raw.withCString { canvas_receive_sync_msg_json(h, $0) }
  }

  func refreshRemotePeers() {
    guard let h = handle, let ptr = canvas_remote_peers_screen_json(h) else {
      remotePeers = []
      return
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8) else { return }
    remotePeers = (try? JSONDecoder().decode([ScreenPeerPresence].self, from: data)) ?? []
  }

  func flushSyncOutbox() {
    syncClient?.flushOutbox()
  }

  // MARK: - Focus-Swap Native Editing & Portable Card Layout

  func beginEditing(atX x: Double, y: Double) {
    guard let h = handle, let ptr = canvas_begin_editing_at(h, x, y) else { return }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    if let data = json.data(using: .utf8) {
      editSession = try? JSONDecoder().decode(CanvasEditSession?.self, from: data)
    }
    onNeedsRedraw?()
  }

  func endEditing() {
    if let h = handle { canvas_end_editing(h) }
    editSession = nil
    onNeedsRedraw?()
  }

  func applyTextSplice(nodeId: String, start: Int, delLen: Int, insert: String, nextCaret: Int) {
    guard let h = handle else { return }
    _ = nodeId.withCString { nid in
      insert.withCString { ins in
        canvas_apply_text_splice(h, nid, start, delLen, ins, nextCaret)
      }
    }
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func refreshEditSession() {
    guard let h = handle, let ptr = canvas_active_edit_session_json(h) else {
      editSession = nil
      return
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    if let data = json.data(using: .utf8) {
      editSession = try? JSONDecoder().decode(CanvasEditSession?.self, from: data)
    }
  }

  func refreshRenderedCards(viewportW: Double, viewportH: Double) {
    guard let h = handle, let ptr = canvas_visible_cards_json(h, viewportW, viewportH) else {
      renderedCards = []
      return
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    if let data = json.data(using: .utf8) {
      renderedCards = (try? JSONDecoder().decode([CanvasRenderedCard].self, from: data)) ?? []
    }
  }

  deinit {
    if let h = handle {
      canvas_destroy(h)
    }
  }

  // MARK: - Unified Action Registry & Hardware Keymap

  func searchActions(query: String) -> [CanvasActionDescriptor] {
    guard let h = handle else { return [] }
    let rawPtr = query.withCString { canvas_search_actions_json(h, $0, true) }
    guard let ptr = rawPtr else { return [] }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8) else { return [] }
    return (try? JSONDecoder().decode([CanvasActionDescriptor].self, from: data)) ?? []
  }

  func runAction(id: String, viewportW: Double, viewportH: Double) {
    guard let h = handle else { return }
    let effect = id.withCString { canvas_run_action(h, $0, viewportW, viewportH) }
    if effect == 2 {
      isPaletteOpen.toggle()
      return
    }
    if effect != 0 {
      syncAfterAction(id: id)
      flushSyncOutbox()
      onNeedsRedraw?()
    }
  }

  func handleKeyDown(
    key: String,
    code: String,
    mods: UInt8,
    nowMs: Double,
    viewportW: Double,
    viewportH: Double
  ) -> Bool {
    guard let h = handle else { return false }
    let result: UInt8 = key.withCString { keyPtr in
      code.withCString { codePtr in
        canvas_handle_key_down(h, keyPtr, codePtr, mods, nowMs, viewportW, viewportH)
      }
    }
    switch result {
    case 2:
      isPaletteOpen.toggle()
      return true
    case 4:
      isSpacePanning = true
      onNeedsRedraw?()
      return true
    case 1, 3:
      flushSyncOutbox()
      onNeedsRedraw?()
      return true
    default:
      return false
    }
  }

  func handleKeyUp(code: String, nowMs: Double) -> Bool {
    guard let h = handle else { return false }
    let result = code.withCString { canvas_handle_key_up(h, $0, nowMs) }
    if result == 5 {
      isSpacePanning = false
      onNeedsRedraw?()
      return true
    }
    if result == 1 {
      onNeedsRedraw?()
      return true
    }
    return false
  }

  private func syncAfterAction(id: String) {
    if id.hasPrefix("pen.preset_"), let last = id.last, let idx = Int(String(last)) {
      activePenPreset = max(0, min(2, idx - 1))
    } else if id.hasPrefix("eraser.preset_"), let last = id.last, let idx = Int(String(last)) {
      activeEraserPreset = max(0, min(2, idx - 1))
    }
  }

  // MARK: - Tool & Preference Controls

  func setToolMode(_ mode: CanvasToolMode) {
    toolMode = mode
    if let h = handle {
      canvas_set_tool_mode(h, mode.rawValue)
    }
    onNeedsRedraw?()
  }

  func toggleEraser() {
    if let h = handle {
      let raw = canvas_toggle_eraser(h)
      if let next = CanvasToolMode(rawValue: raw) {
        toolMode = next
      }
    }
    onNeedsRedraw?()
  }

  func togglePreviousTool() {
    if let h = handle {
      let raw = canvas_toggle_previous_tool(h)
      if let next = CanvasToolMode(rawValue: raw) {
        toolMode = next
      }
    }
    onNeedsRedraw?()
  }

  func selectPenPreset(_ index: Int) {
    let clamped = max(0, min(2, index))
    activePenPreset = clamped
    if let h = handle {
      canvas_select_pen_preset(h, UInt8(clamped))
    }
    onNeedsRedraw?()
  }

  func setPenPresetWidth(_ index: Int, width: Float) {
    let clampedIdx = max(0, min(2, index))
    let clampedW = max(1.0, min(24.0, width))
    penPresets[clampedIdx] = clampedW
    if let h = handle {
      canvas_set_pen_preset_width(h, UInt8(clampedIdx), clampedW)
    }
    onNeedsRedraw?()
  }

  func selectEraserPreset(_ index: Int) {
    let clamped = max(0, min(2, index))
    activeEraserPreset = clamped
    if let h = handle {
      canvas_select_eraser_preset(h, UInt8(clamped))
    }
    onNeedsRedraw?()
  }

  func setEraserPresetRadius(_ index: Int, radius: Float) {
    let clampedIdx = max(0, min(2, index))
    let clampedR = max(4.0, min(64.0, radius))
    eraserPresets[clampedIdx] = clampedR
    if let h = handle {
      canvas_set_eraser_preset_radius(h, UInt8(clampedIdx), clampedR)
    }
    onNeedsRedraw?()
  }

  func setEraserMode(_ mode: CanvasEraserMode) {
    eraserMode = mode
    if let h = handle {
      canvas_set_eraser_mode(h, mode.rawValue)
    }
    onNeedsRedraw?()
  }

  func selectColor(_ index: Int) {
    guard index >= 0, index < colors.count else { return }
    activeColorIndex = index
    if let h = handle {
      canvas_select_color(h, index)
    }
    onNeedsRedraw?()
  }

  func addColor(_ color: Color) {
    let oklch = OklchColor.fromUIColor(UIColor(color))
    colors.append(oklch)
    activeColorIndex = colors.count - 1
    if let h = handle {
      _ = canvas_add_color_oklch(h, oklch.l, oklch.c, oklch.h)
    }
    onNeedsRedraw?()
  }

  func pan(dx: Double, dy: Double) {
    if let h = handle {
      canvas_pan(h, dx, dy)
    }
    onNeedsRedraw?()
  }

  func zoom(anchorX: Double, anchorY: Double, factor: Double) {
    if let h = handle {
      canvas_zoom(h, anchorX, anchorY, factor)
    }
    onNeedsRedraw?()
  }

  func resetCamera() {
    if let h = handle {
      canvas_reset_camera(h)
    }
    zoomPercent = 100
    onNeedsRedraw?()
  }

  func pointerDown(x: Double, y: Double, tsMs: Double, pressure: Float) {
    if let h = handle {
      canvas_pointer_down(h, x, y, tsMs, pressure)
      if toolMode == .ink {
        canvas_queue_presence(h, x, y, true)
        lastPresenceSendTime = CACurrentMediaTime()
        flushSyncOutbox()
      }
    }
    onNeedsRedraw?()
  }

  func pointerMoveBatch(_ packed: [Double]) {
    guard let h = handle, packed.count >= 4 else { return }
    packed.withUnsafeBufferPointer { buf in
      if let base = buf.baseAddress {
        canvas_pointer_move_batch(h, base, buf.count)
      }
    }
    if toolMode == .ink {
      let now = CACurrentMediaTime()
      if now - lastPresenceSendTime >= 0.033 {
        lastPresenceSendTime = now
        let lastX = packed[packed.count - 4]
        let lastY = packed[packed.count - 3]
        canvas_queue_presence(h, lastX, lastY, true)
        flushSyncOutbox()
      }
    }
    onNeedsRedraw?()
  }

  func pointerUp(x: Double, y: Double, tsMs: Double, pressure: Float) {
    if let h = handle {
      canvas_pointer_up(h, x, y, tsMs, pressure)
    }
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func pointerCancel() {
    if let h = handle {
      canvas_pointer_cancel(h)
    }
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func createCardCentered(viewportW: Double, viewportH: Double) {
    if let h = handle {
      _ = canvas_create_card_centered(h, viewportW, viewportH)
    }
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func undo() {
    if let h = handle {
      _ = canvas_undo(h)
    }
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func redo() {
    if let h = handle {
      _ = canvas_redo(h)
    }
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func prepareFrame(viewportW: Double, viewportH: Double) -> CanvasFrameView {
    guard let h = handle else {
      return CanvasFrameView(
        origin_x: 0,
        origin_y: 0,
        zoom: 1,
        rect_ptr: nil,
        rect_float_len: 0,
        ink_ptr: nil,
        ink_float_len: 0,
        ink_batch_ptr: nil,
        ink_batch_float_len: 0,
        node_count: 0,
        tool_mode: 0,
        eraser_mode: 0,
        active_pen_width: 4,
        active_eraser_radius: 16,
        active_color_r: 0.25,
        active_color_g: 0.45,
        active_color_b: 0.95,
        active_color_a: 1,
        can_undo: false,
        can_redo: false
      )
    }
    let view = canvas_prepare_frame(h, viewportW, viewportH)
    let nextZoom = Int((view.zoom * 100.0).rounded())
    if nextZoom != zoomPercent { zoomPercent = nextZoom }
    let nextNodes = Int(view.node_count)
    if nextNodes != nodeCount { nodeCount = nextNodes }
    if let nextTool = CanvasToolMode(rawValue: view.tool_mode), nextTool != toolMode {
      toolMode = nextTool
    }
    if let nextEraser = CanvasEraserMode(rawValue: view.eraser_mode), nextEraser != eraserMode {
      eraserMode = nextEraser
    }
    if abs(penPresets[activePenPreset] - view.active_pen_width) > 0.05 {
      penPresets[activePenPreset] = view.active_pen_width
    }
    if abs(eraserPresets[activeEraserPreset] - view.active_eraser_radius) > 0.05 {
      eraserPresets[activeEraserPreset] = view.active_eraser_radius
    }
    if view.can_undo != canUndo { canUndo = view.can_undo }
    if view.can_redo != canRedo { canRedo = view.can_redo }
    refreshRenderedCards(viewportW: viewportW, viewportH: viewportH)
    refreshEditSession()
    let now = CACurrentMediaTime()
    let dt = min(max(now - lastPresenceStepTime, 0.0), 0.1)
    lastPresenceStepTime = now
    let step = canvas_step_presence(h, dt)
    if (step & 1) != 0 {
      refreshRemotePeers()
    }
    if step != 0 {
      onNeedsRedraw?()
    }
    return view
  }
}
