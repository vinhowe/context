import Foundation
import GameController
import Observation
import SwiftUI
import UIKit

enum CanvasToolMode: UInt8, Sendable {
  case select = 0
  case ink = 1
  case eraser = 2
  case hand = 3
  case text = 4
  case lasso = 5
  case section = 6
  case connector = 7
  case card = 8
}

enum CanvasEraserMode: UInt8, Sendable {
  case vectorSplit = 0
  case wholeStroke = 1
}

enum CanvasActionCheckKind: String, Codable, Equatable, Sendable {
  case checkbox
  case radio
}

struct CanvasActionCheckState: Codable, Equatable, Sendable {
  let kind: CanvasActionCheckKind
  let checked: Bool
  let mixed: Bool?

  var isMixed: Bool { mixed ?? false }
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
  let check: CanvasActionCheckState?
  let ui_key_input: String?
  let ui_key_mods: UInt8
}

/// Perceptual OKLCH color matching `canvas_math::Oklch` and `Shaders.metal`.
struct OklchColor: Codable, Equatable, Hashable, Sendable {
  var l: Float
  var c: Float
  var h: Float
  var a: Float

  init(l: Float, c: Float, h: Float, a: Float = 1.0) {
    self.l = l
    self.c = c
    self.h = h
    self.a = a
  }

  enum CodingKeys: String, CodingKey {
    case l, c, h, a
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    l = try container.decode(Float.self, forKey: .l)
    c = try container.decode(Float.self, forKey: .c)
    h = try container.decode(Float.self, forKey: .h)
    a = try container.decodeIfPresent(Float.self, forKey: .a) ?? 1.0
  }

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

/// Mirror of Rust `canvas_schema::ToolPreferences` synced via `/api/prefs`.
struct CanvasToolPrefsSnapshot: Codable, Equatable, Sendable {
  let pen_presets: [Float]
  let active_pen_preset: Int
  let eraser_presets: [Float]
  let active_eraser_preset: Int
  let eraser_mode: String
  let color_presets: [OklchColor]
  let active_color_index: Int
}

struct CanvasSemanticNode: Codable, Identifiable, Equatable, Sendable {
  let id: String
  let role: String
  let label: String
  let screen_rect: CanvasScreenRect
  let children: [String]
  let source_id: String?
  let target_id: String?
  let heading_level: UInt8?
  let spoken_math: String?
  let math_ml: String?
  let markdown_source: String?
}

struct CanvasSemanticTree: Codable, Equatable, Sendable {
  let reading_order: [CanvasSemanticNode]
}

struct CanvasRenderedWidget: Codable, Identifiable, Equatable, Sendable {
  let node_id: String
  let bundle_id: String
  let title: String?
  let html: String?
  let state_json: String
  let snapshot_data_url: String?
  let summary: String?
  let error_message: String?
  let screen_x: Double
  let screen_y: Double
  let screen_width: Double
  let screen_height: Double
  let rotation_rad: Double
  let zoom: Double
  let is_selected: Bool
  let is_interacting: Bool

  var id: String { node_id }
}

struct CanvasPendingOcrStroke: Codable, Identifiable, Equatable, Sendable {
  let node_id: String
  let bounds: CanvasScreenRect
  let origin: CanvasScreenPoint
  let base_width: Float
  let abs_points: [CanvasScreenPoint]
  let created_at_ms: Int64
  let ocr_updated_at_ms: Int64?

  var id: String { node_id }
}

struct CanvasInkOcrPayload: Codable, Equatable, Sendable {
  let node_id: String
  let ocr_text: String
  let confidence: Float
  let lang: String?
  let updated_at_ms: Int64
}

enum CanvasMediaLockState: Equatable, Sendable {
  case none
  case unlocked
  case locked
  case mixed
}

enum CanvasImageAssetKind: String, Codable, Equatable, Sendable {
  case media_image
  case media_pdf_page
  case widget_snapshot
}

struct CanvasImageAssetDescriptor: Codable, Equatable, Sendable {
  let texture_id: UInt32
  let kind: CanvasImageAssetKind
  let sha256: String?
  let mime: String?
  let page_index: UInt32?
  let data_url: String?
  let world_width: Double
  let world_height: Double
  let target_px_w: UInt32
  let target_px_h: UInt32
}

enum CanvasMediaSourceSpec: Encodable, Sendable {
  case image(blob: String, mime: String)
  case pdfPage(blob: String, pageIndex: UInt32)

  private enum CodingKeys: String, CodingKey {
    case kind, blob, mime, page_index
  }

  func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    switch self {
    case .image(let blob, let mime):
      try container.encode("image", forKey: .kind)
      try container.encode(blob, forKey: .blob)
      try container.encode(mime, forKey: .mime)
    case .pdfPage(let blob, let pageIndex):
      try container.encode("pdf_page", forKey: .kind)
      try container.encode(blob, forKey: .blob)
      try container.encode(pageIndex, forKey: .page_index)
    }
  }
}

struct CanvasMediaCreateItem: Encodable, Sendable {
  let source: CanvasMediaSourceSpec
  let width: Double
  let height: Double
  let x: Double?
  let y: Double?
  let is_locked: Bool?

  init(
    source: CanvasMediaSourceSpec,
    width: Double,
    height: Double,
    x: Double? = nil,
    y: Double? = nil,
    is_locked: Bool? = nil
  ) {
    self.source = source
    self.width = width
    self.height = height
    self.x = x
    self.y = y
    self.is_locked = is_locked
  }
}

private struct CanvasMediaCreateRequest: Encodable {
  let items: [CanvasMediaCreateItem]
  let screen_x: Double?
  let screen_y: Double?
  let gap: Double
  let select_created: Bool
}

private func withOptionalCString<R>(_ value: String?, _ body: (UnsafePointer<CChar>?) -> R) -> R {
  if let value {
    return value.withCString { body($0) }
  }
  return body(nil)
}

/// Safe Swift wrapper around the headless Rust `CanvasHandle` (`crates/canvas-ffi`).
@MainActor
@Observable
final class CanvasEngineBridge {
  @ObservationIgnored nonisolated(unsafe) private var handle: OpaquePointer?
  @ObservationIgnored var onNeedsRedraw: (@MainActor () -> Void)?
  @ObservationIgnored var onBoardDeleted: (@MainActor (String) -> Void)?
  @ObservationIgnored private var isDisposed = false
  @ObservationIgnored private var hasStartedSync = false
  @ObservationIgnored private var kbObservers: [NSObjectProtocol] = []
  @ObservationIgnored private var syncClient: CanvasSyncClient?
  @ObservationIgnored private var prefsLoadTask: Task<Void, Never>?
  @ObservationIgnored private var prefsSaveTask: Task<Void, Never>?
  @ObservationIgnored private var lastPresenceStepTime: CFTimeInterval = CACurrentMediaTime()
  @ObservationIgnored private var lastPresenceSendTime: CFTimeInterval = 0
  @ObservationIgnored private let ocrService = VisionOCRService()
  @ObservationIgnored private var ocrTask: Task<Void, Never>?
  @ObservationIgnored var isInteractingForFrameBudget = false
  @ObservationIgnored private var lastSemanticHash: UInt64? = nil
  @ObservationIgnored private var lastCameraOriginX: Double = 0
  @ObservationIgnored private var lastCameraOriginY: Double = 0
  @ObservationIgnored private var lastCameraZoom: Double = 1.0
  @ObservationIgnored private var lastViewportW: Double = 0
  @ObservationIgnored private var lastViewportH: Double = 0
  @ObservationIgnored private var lastDpr: Double = 0
  @ObservationIgnored private var cachedImageAssetsEpoch: UInt64? = nil
  @ObservationIgnored private var cachedImageAssets: [CanvasImageAssetDescriptor] = []
  @ObservationIgnored var captureActiveWidgetSnapshot: (@MainActor (@escaping @MainActor @Sendable (String?) -> Void) -> Void)?
  @ObservationIgnored var captureWidgetSnapshotOwnerId: ObjectIdentifier?
  @ObservationIgnored private(set) var isCapturingWidgetSnapshot = false
  @ObservationIgnored private var lastPresencePos: CGPoint?
  @ObservationIgnored private var lastPresenceTool: CanvasToolMode?
  private static let presenceThrottleSec: CFTimeInterval = 0.033
  private static let presenceDeadbandPt: Double = 2.0
  let boardId: String

  var toolMode: CanvasToolMode = .select
  var syncStatus: CanvasSyncStatus = .offline
  var remotePeers: [ScreenPeerPresence] = []
  var renderedCards: [CanvasRenderedCard] = []
  var renderedSections: [CanvasVisibleSection] = []
  var renderedWidgets: [CanvasRenderedWidget] = []
  var activeWidget: CanvasRenderedWidget? = nil
  var semanticTree: CanvasSemanticTree = CanvasSemanticTree(reading_order: [])
  var widgetSandboxResetToken: Int = 0
  private(set) var editingSectionId: String? = nil
  var renderedConnectors: [CanvasVisibleConnector] = []
  private(set) var editingConnectorId: String? = nil
  var selectionOverlay: CanvasSelectionOverlay = .empty
  var mediaLockState: CanvasMediaLockState = .none
  var editSession: CanvasEditSession? = nil

  var activeMediaLock: Bool? {
    switch mediaLockState {
    case .locked: return true
    case .unlocked: return false
    case .none, .mixed: return nil
    }
  }
  var eraserMode: CanvasEraserMode = .vectorSplit
  var penPresets: [Float] = [2.0, 4.0, 8.0]
  var activePenPreset: Int = 1
  var eraserPresets: [Float] = [8.0, 16.0, 32.0]
  var activeEraserPreset: Int = 1
  var colors: [OklchColor] = []
  var activeColorIndex: Int = 0

  var isPaletteOpen: Bool = false
  var isSpacePanning: Bool = false
  var hasHardwareKeyboard: Bool = GCKeyboard.coalesced != nil
  let toastController = CanvasToastController()

  var zoomPercent: Int = 100
  var nodeCount: Int = 0
  var canUndo: Bool = false
  var canRedo: Bool = false
  var fps: Int = 120
  var rustPrepMs: Double = 0.0
  var isIdle: Bool = false

  /// Derive whether the primary input modality is touch (coarse) from platform capabilities,
  /// so Mac Catalyst and "Designed for iPad" builds on macOS get desktop outer-corner rotation
  /// while native iPadOS/iOS show the floating bottom rotate button.
  static func detectPrimaryInputCoarse() -> Bool {
    #if targetEnvironment(macCatalyst) || os(macOS)
      return false
    #else
      if ProcessInfo.processInfo.isiOSAppOnMac {
        return false
      }
      let idiom = UIDevice.current.userInterfaceIdiom
      return idiom == .pad || idiom == .phone
    #endif
  }

  init(boardId: String = "home", autoStartSync: Bool = true) {
    self.boardId = boardId
    handle = boardId.withCString { canvas_create($0) }
    registerBundledFonts()
    setPrimaryInputCoarse(Self.detectPrimaryInputCoarse())
    hydratePrefsFromRust()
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
    syncClient = CanvasSyncClient(bridge: self)
    if autoStartSync {
      startSync()
    }
  }

  @discardableResult
  func registerFont(key: String, data: Data) -> Bool {
    let registered = registerFontRaw(key: key, data: data)
    if registered {
      onNeedsRedraw?()
    }
    return registered
  }

  @discardableResult
  func registerBundledFonts() -> Int {
    guard !isDisposed, handle != nil else { return 0 }
    let urls = (Bundle.main.urls(forResourcesWithExtension: "ttf", subdirectory: nil) ?? [])
      .sorted { $0.lastPathComponent < $1.lastPathComponent }
    var registeredCount = 0
    for url in urls {
      guard let data = try? Data(contentsOf: url), !data.isEmpty else { continue }
      let key = url.deletingPathExtension().lastPathComponent
      if registerFontRaw(key: key, data: data) {
        registeredCount += 1
      }
    }
    if registeredCount > 0 {
      onNeedsRedraw?()
    }
    return registeredCount
  }

  private func registerFontRaw(key: String, data: Data) -> Bool {
    guard !isDisposed, let h = handle, !key.isEmpty, !data.isEmpty else { return false }
    return key.withCString { keyPtr in
      data.withUnsafeBytes { raw -> Bool in
        guard let base = raw.bindMemory(to: UInt8.self).baseAddress else { return false }
        return canvas_register_font(h, keyPtr, base, data.count)
      }
    }
  }

  func startSync() {
    guard !isDisposed, !hasStartedSync else { return }
    hasStartedSync = true
    syncClient?.start()
    prefsLoadTask?.cancel()
    prefsLoadTask = Task { [weak self] in
      await self?.loadRemotePrefs()
    }
  }

  @discardableResult
  func applyToolPrefsJson(_ json: String) -> Bool {
    guard !isDisposed, let h = handle else { return false }
    let applied = json.withCString { canvas_apply_tool_prefs_json(h, $0) }
    if applied {
      hydratePrefsFromRust()
      onNeedsRedraw?()
    }
    return applied
  }

  func notifyBoardDeleted() {
    guard !isDisposed else { return }
    onBoardDeleted?(boardId)
  }

  func dispose() {
    guard !isDisposed else { return }
    isDisposed = true
    prefsLoadTask?.cancel()
    prefsLoadTask = nil
    prefsSaveTask?.cancel()
    prefsSaveTask = nil
    ocrTask?.cancel()
    ocrTask = nil
    captureActiveWidgetSnapshot = nil
    captureWidgetSnapshotOwnerId = nil
    isCapturingWidgetSnapshot = false
    syncClient?.stop()
    syncClient = nil
    let nc = NotificationCenter.default
    for observer in kbObservers {
      nc.removeObserver(observer)
    }
    kbObservers.removeAll()
    onNeedsRedraw = nil
    onBoardDeleted = nil
    editSession = nil
    editingSectionId = nil
    editingConnectorId = nil
    isPaletteOpen = false
    isSpacePanning = false
    toastController.dismiss()
    selectionOverlay = .empty
    mediaLockState = .none
    lastDpr = 0
    cachedImageAssetsEpoch = nil
    cachedImageAssets = []
    renderedCards = []
    renderedSections = []
    renderedConnectors = []
    renderedWidgets = []
    activeWidget = nil
    lastSemanticHash = nil
    semanticTree = CanvasSemanticTree(reading_order: [])
    widgetSandboxResetToken &+= 1
    remotePeers = []
    syncStatus = .offline
    let h = handle
    handle = nil
    if let h {
      canvas_destroy(h)
    }
  }

  private func readToolPrefsJson() -> String? {
    guard let h = handle, let ptr = canvas_tool_prefs_json(h) else { return nil }
    defer { canvas_free_string(ptr) }
    return String(cString: ptr)
  }

  private func hydratePrefsFromRust() {
    guard let json = readToolPrefsJson(),
      let data = json.data(using: .utf8),
      let snap = try? JSONDecoder().decode(CanvasToolPrefsSnapshot.self, from: data)
    else { return }
    if snap.pen_presets.count >= 3 { penPresets = Array(snap.pen_presets.prefix(3)) }
    activePenPreset = max(0, min(2, snap.active_pen_preset))
    if snap.eraser_presets.count >= 3 { eraserPresets = Array(snap.eraser_presets.prefix(3)) }
    activeEraserPreset = max(0, min(2, snap.active_eraser_preset))
    eraserMode = snap.eraser_mode == "whole_stroke" ? .wholeStroke : .vectorSplit
    if !snap.color_presets.isEmpty { colors = snap.color_presets }
    activeColorIndex = max(0, min(max(colors.count - 1, 0), snap.active_color_index))
  }

  private func loadRemotePrefs() async {
    guard !isDisposed, let client = syncClient, let json = await client.loadToolPrefsJson() else {
      return
    }
    guard !Task.isCancelled, !isDisposed else { return }
    _ = applyToolPrefsJson(json)
  }

  private func scheduleSavePrefs() {
    guard let json = readToolPrefsJson() else { return }
    prefsSaveTask?.cancel()
    prefsSaveTask = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(250))
      guard !Task.isCancelled else { return }
      await self?.syncClient?.saveToolPrefsJson(json)
    }
  }

  // MARK: - Authoritative Sync & Presence

  func setClientIdentity(clientId: String, displayName: String, clientKind: String = "ipad") {
    guard let h = handle else { return }
    clientId.withCString { cid in
      displayName.withCString { name in
        clientKind.withCString { kind in
          canvas_set_client_identity(h, cid, name, kind)
        }
      }
    }
  }

  func syncConnected() {
    if let h = handle { canvas_sync_connected(h) }
  }

  func syncDisconnected() {
    lastPresencePos = nil
    lastPresenceTool = nil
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
    let changed = raw.withCString { canvas_receive_sync_msg_json(h, $0) }
    if changed {
      afterSyncMutation(handle: h)
    }
    return changed
  }

  /// Decode and apply a `CANV1` (`postcard` + `lz4_flex`) binary board snapshot.
  @discardableResult
  func receiveSnapshotBin(_ data: Data) -> Bool {
    guard !isDisposed, let h = handle, !data.isEmpty else { return false }
    let changed = data.withUnsafeBytes { raw -> Bool in
      guard let base = raw.bindMemory(to: UInt8.self).baseAddress else { return false }
      return canvas_receive_snapshot_bin(h, base, raw.count)
    }
    if changed {
      afterSyncMutation(handle: h)
      refreshRemotePeers()
      onNeedsRedraw?()
    }
    return changed
  }

  /// Export the current synced authoritative board state as `CANV1` binary bytes for disk caching.
  func exportSnapshotBin() -> Data? {
    guard !isDisposed, let h = handle else { return nil }
    var outLen: Int = 0
    guard let ptr = canvas_export_snapshot_bin(h, &outLen), outLen > 0 else { return nil }
    defer { canvas_free_bytes(ptr, outLen) }
    return Data(bytes: ptr, count: outLen)
  }

  func lastSeenSeq() -> UInt64 {
    guard !isDisposed, let h = handle else { return 0 }
    return canvas_last_seen_seq(h)
  }

  private func afterSyncMutation(handle h: OpaquePointer) {
    if activeWidget != nil, let sPtr = canvas_active_widget_session_json(h) {
      defer { canvas_free_string(sPtr) }
      let json = String(cString: sPtr)
      if let data = json.data(using: .utf8) {
        do {
          let decoded = try JSONDecoder().decode(CanvasRenderedWidget?.self, from: data)
          if decoded != activeWidget {
            activeWidget = decoded
            if decoded == nil {
              widgetSandboxResetToken &+= 1
              isCapturingWidgetSnapshot = false
            }
          }
        } catch {}
      }
    }
    if editSession != nil {
      refreshEditSession()
    }
    refreshSemanticTree()
    scheduleOcrIfNeeded()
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

  func emitPresence(x: Double, y: Double, visible: Bool, force: Bool = false) {
    guard let h = handle else { return }
    let now = CACurrentMediaTime()
    if visible {
      let toolChanged = lastPresenceTool != toolMode
      if !force && !toolChanged {
        if now - lastPresenceSendTime < Self.presenceThrottleSec { return }
        if let prev = lastPresencePos, hypot(x - prev.x, y - prev.y) < Self.presenceDeadbandPt {
          return
        }
      }
      lastPresencePos = CGPoint(x: x, y: y)
      lastPresenceTool = toolMode
    } else {
      if !force && lastPresencePos == nil { return }
      lastPresencePos = nil
      lastPresenceTool = nil
    }
    lastPresenceSendTime = now
    canvas_queue_presence(h, x, y, visible)
    flushSyncOutbox()
  }

  func resetPresenceStepClock() {
    lastPresenceStepTime = CACurrentMediaTime()
  }

  func clearPresence(force: Bool = false) {
    emitPresence(x: 0, y: 0, visible: false, force: force)
  }

  private func reemitPresenceForToolChange() {
    guard let pos = lastPresencePos, lastPresenceTool != toolMode else { return }
    emitPresence(x: pos.x, y: pos.y, visible: true, force: true)
  }

  // MARK: - Focus-Swap Native Editing & Portable Card Layout

  func setEditingSection(_ id: String?) {
    editingSectionId = id
    if !isDisposed, let h = handle {
      withOptionalCString(id) { canvas_set_editing_section(h, $0) }
    }
    if id != nil, lastViewportW > 0, lastViewportH > 0 {
      refreshRenderedSections(viewportW: lastViewportW, viewportH: lastViewportH)
    } else if id == nil, !renderedSections.isEmpty {
      renderedSections = []
    }
    onNeedsRedraw?()
  }

  func setEditingConnector(_ id: String?) {
    editingConnectorId = id
    if !isDisposed, let h = handle {
      withOptionalCString(id) { canvas_set_editing_connector(h, $0) }
    }
    if id != nil, lastViewportW > 0, lastViewportH > 0 {
      refreshRenderedConnectors(viewportW: lastViewportW, viewportH: lastViewportH)
    } else if id == nil, !renderedConnectors.isEmpty {
      renderedConnectors = []
    }
    onNeedsRedraw?()
  }

  @discardableResult
  func beginEditing(atX x: Double, y: Double) -> Bool {
    if activeWidget != nil || isCapturingWidgetSnapshot {
      widgetSandboxResetToken &+= 1
      isCapturingWidgetSnapshot = false
      endWidgetInteraction()
    }
    if lastViewportW > 0 && lastViewportH > 0 {
      refreshRenderedSections(viewportW: lastViewportW, viewportH: lastViewportH)
    }
    if let hitSection = renderedSections.first(where: { s in
      x >= s.header_x && x <= s.header_x + s.header_width
        && y >= s.header_y && y <= s.header_y + s.header_height
    }) {
      setEditingSection(hitSection.node_id)
      return true
    }
    if editingSectionId == nil && !renderedSections.isEmpty {
      renderedSections = []
    }
    if let h = handle, let connPtr = canvas_hit_test_connector_at(h, x, y) {
      let cid = String(cString: connPtr)
      canvas_free_string(connPtr)
      setEditingConnector(cid)
      return true
    }
    guard let h = handle, let ptr = canvas_begin_editing_at(h, x, y) else { return false }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    if let data = json.data(using: .utf8) {
      let decoded = try? JSONDecoder().decode(CanvasEditSession?.self, from: data)
      if decoded != editSession { editSession = decoded }
    }
    refreshSelectionOverlay()
    onNeedsRedraw?()
    return editSession != nil
  }

  func endEditing() {
    if let h = handle { canvas_end_editing(h) }
    if editSession != nil { editSession = nil }
    refreshSelectionOverlay()
    flushSyncOutbox()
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
      if editSession != nil { editSession = nil }
      return
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    if let data = json.data(using: .utf8) {
      let decoded = try? JSONDecoder().decode(CanvasEditSession?.self, from: data)
      if decoded != editSession { editSession = decoded }
    }
  }

  func refreshRenderedCards(viewportW: Double, viewportH: Double) {
    guard let h = handle, let ptr = canvas_visible_cards_json(h, viewportW, viewportH) else {
      if !renderedCards.isEmpty { renderedCards = [] }
      return
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    if let data = json.data(using: .utf8) {
      let decoded = (try? JSONDecoder().decode([CanvasRenderedCard].self, from: data)) ?? []
      if decoded != renderedCards { renderedCards = decoded }
    }
  }

  func refreshRenderedSections(viewportW: Double, viewportH: Double) {
    guard let h = handle, let ptr = canvas_visible_sections_json(h, viewportW, viewportH) else {
      renderedSections = []
      return
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    if let data = json.data(using: .utf8) {
      let decoded = (try? JSONDecoder().decode([CanvasVisibleSection].self, from: data)) ?? []
      if decoded != renderedSections { renderedSections = decoded }
    }
  }

  func refreshRenderedConnectors(viewportW: Double, viewportH: Double) {
    guard let h = handle, let ptr = canvas_visible_connectors_json(h, viewportW, viewportH) else {
      renderedConnectors = []
      return
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    if let data = json.data(using: .utf8) {
      let decoded = (try? JSONDecoder().decode([CanvasVisibleConnector].self, from: data)) ?? []
      if decoded != renderedConnectors { renderedConnectors = decoded }
    }
  }

  // MARK: - Slice 3A Selection, Transforms & Loose Text Style Controls

  func refreshSelectionOverlay() {
    guard let h = handle, let ptr = canvas_selection_overlay_json(h) else {
      selectionOverlay = .empty
      if mediaLockState != .none { mediaLockState = .none }
      return
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    if let data = json.data(using: .utf8),
      let decoded = try? JSONDecoder().decode(CanvasSelectionOverlay.self, from: data)
    {
      if decoded != selectionOverlay { selectionOverlay = decoded }
      let hasMediaToggle = decoded.context_actions.contains { $0.id == "arrange.toggle_lock" }
      let nextLockState: CanvasMediaLockState
      if !hasMediaToggle {
        nextLockState = .none
      } else if let locked = decoded.active_media_lock {
        nextLockState = locked ? .locked : .unlocked
      } else {
        nextLockState = .mixed
      }
      if nextLockState != mediaLockState { mediaLockState = nextLockState }
    }
  }

  func updateHoverScreen(x: Double, y: Double) {
    guard let h = handle else { return }
    canvas_update_hover_screen(h, x, y)
    refreshSelectionOverlay()
  }

  func selectPointerDown(x: Double, y: Double, shift: Bool = false) {
    guard let h = handle else { return }
    canvas_select_pointer_down(h, x, y, shift)
    refreshSelectionOverlay()
    refreshEditSession()
    onNeedsRedraw?()
  }

  func selectPointerMove(x: Double, y: Double, shift: Bool = false) {
    guard let h = handle else { return }
    canvas_select_pointer_move(h, x, y, shift)
    refreshSelectionOverlay()
    onNeedsRedraw?()
  }

  func selectPointerUp(x: Double, y: Double) {
    guard let h = handle else { return }
    canvas_select_pointer_up(h, x, y)
    refreshSelectionOverlay()
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectionFont(_ font: String) {
    guard let h = handle else { return }
    font.withCString { canvas_set_selection_font(h, $0) }
    refreshSelectionOverlay()
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectionAlign(_ align: String) {
    guard let h = handle else { return }
    align.withCString { canvas_set_selection_align(h, $0) }
    refreshSelectionOverlay()
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectedTextSizing(_ sizing: String) {
    guard let h = handle else { return }
    sizing.withCString { canvas_set_selected_text_sizing(h, $0) }
    refreshSelectionOverlay()
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectedTextSize(_ sizePx: Double) {
    guard let h = handle else { return }
    canvas_set_selected_text_size(h, sizePx)
    refreshSelectionOverlay()
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func adjustSelectionFontSize(_ deltaPx: Double) {
    guard let h = handle else { return }
    canvas_adjust_selection_font_size(h, deltaPx)
    refreshSelectionOverlay()
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectionInkColor(_ color: OklchColor) {
    guard let h = handle else { return }
    canvas_set_selection_ink_color(h, color.l, color.c, color.h)
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func adjustSelectionInkWidth(_ delta: Float) {
    guard let h = handle else { return }
    canvas_adjust_selection_ink_width(h, delta)
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSectionTitle(nodeId: String, title: String) {
    setEditingSection(nil)
    guard let h = handle else { return }
    nodeId.withCString { nid in
      title.withCString { t in
        _ = canvas_set_section_title(h, nid, t)
      }
    }
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectionSectionFill(_ color: OklchColor) {
    guard let h = handle else { return }
    canvas_set_selection_section_fill(h, color.l, color.c, color.h)
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectionConnectorColor(_ color: OklchColor) {
    guard let h = handle else { return }
    canvas_set_selection_connector_color(h, color.l, color.c, color.h)
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func adjustSelectionConnectorWidth(_ delta: Float) {
    guard let h = handle else { return }
    canvas_adjust_selection_connector_width(h, delta)
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectionConnectorCaps(startCap: String, endCap: String) {
    guard let h = handle else { return }
    startCap.withCString { sPtr in
      endCap.withCString { ePtr in
        canvas_set_selection_connector_caps(h, sPtr, ePtr)
      }
    }
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func cycleSelectionConnectorCaps() {
    guard let h = handle else { return }
    canvas_cycle_selection_connector_caps(h)
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setConnectorLabel(nodeId: String, label: String) {
    setEditingConnector(nil)
    guard let h = handle else { return }
    nodeId.withCString { nid in
      label.withCString { lbl in
        _ = canvas_set_connector_label(h, nid, lbl)
      }
    }
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func prepareContextMenu(atX x: Double, y: Double) -> [CanvasContextAction] {
    guard let h = handle, let ptr = canvas_prepare_context_menu_at_json(h, x, y, true) else {
      return []
    }
    defer { canvas_free_string(ptr) }
    refreshSelectionOverlay()
    refreshEditSession()
    onNeedsRedraw?()
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8) else { return [] }
    return (try? JSONDecoder().decode([CanvasContextAction].self, from: data)) ?? []
  }

  func pointerHoverUnified(x: Double, y: Double, mods: UInt8 = 0, force: Bool = false) {
    guard let h = handle else { return }
    canvas_pointer_hover_unified(h, x, y, mods)
    emitPresence(x: x, y: y, visible: true, force: force)
    refreshSelectionOverlay()
  }

  func pointerHoverEnded() {
    clearPresence()
  }

  func pointerDownUnified(
    x: Double,
    y: Double,
    tsMs: Double,
    pressure: Float,
    mods: UInt8 = 0,
    forcePan: Bool = false
  ) {
    guard let h = handle else { return }
    canvas_pointer_down_unified(h, x, y, tsMs, pressure, mods, forcePan)
    emitPresence(x: x, y: y, visible: true, force: true)
    refreshSelectionOverlay()
    refreshEditSession()
    onNeedsRedraw?()
  }

  func pointerMoveUnifiedBatch(_ packed: [Double], mods: UInt8 = 0) {
    guard let h = handle, packed.count >= 4 else { return }
    packed.withUnsafeBufferPointer { buf in
      if let base = buf.baseAddress {
        canvas_pointer_move_unified_batch(h, base, buf.count, mods)
      }
    }
    let lastX = packed[packed.count - 4]
    let lastY = packed[packed.count - 3]
    emitPresence(x: lastX, y: lastY, visible: true)
    refreshSelectionOverlay()
    onNeedsRedraw?()
  }

  func pointerUpUnified(x: Double, y: Double, tsMs: Double, pressure: Float) {
    guard let h = handle else { return }
    canvas_pointer_up_unified(h, x, y, tsMs, pressure)
    emitPresence(x: x, y: y, visible: true, force: true)
    refreshSelectionOverlay()
    refreshEditSession()
    refreshSemanticTree()
    scheduleOcrIfNeeded()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  deinit {
    if let h = handle {
      canvas_destroy(h)
    }
  }

  // MARK: - Unified Action Registry & Hardware Keymap

  /// Desktop/Web-only actions with no native iPad counterpart (no CodeMirror Vim mode or Web file download).
  private static let unsupportedIPadActions: Set<String> = [
    "dev.export_trace",
    "editor.toggle_vim_mode",
  ]

  func searchActions(query: String) -> [CanvasActionDescriptor] {
    guard let h = handle else { return [] }
    let rawPtr = query.withCString { canvas_search_actions_json(h, $0, true) }
    guard let ptr = rawPtr else { return [] }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8) else { return [] }
    let decoded = (try? JSONDecoder().decode([CanvasActionDescriptor].self, from: data)) ?? []
    return decoded.filter { !Self.unsupportedIPadActions.contains($0.id) }
  }

  func runAction(
    id: String,
    viewportW: Double,
    viewportH: Double,
    source: CanvasInvocationSource = .toolbar
  ) {
    guard let h = handle, !Self.unsupportedIPadActions.contains(id) else { return }
    let rawPtr = id.withCString {
      canvas_run_action_with_source_json(h, $0, source.rawValue, viewportW, viewportH)
    }
    guard let ptr = rawPtr else { return }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8),
      let outcome = try? JSONDecoder().decode(CanvasActionOutcome.self, from: data)
    else { return }
    if let toast = outcome.toast {
      toastController.show(toast)
    }
    if outcome.effect == "open_palette" {
      isPaletteOpen.toggle()
      return
    }
    if outcome.effect == "edit_connector_label" {
      refreshSelectionOverlay()
      setEditingConnector(selectionOverlay.selected_ids.first)
      return
    }
    if outcome.handled {
      syncAfterAction(id: id)
      refreshSelectionOverlay()
      refreshEditSession()
      refreshSemanticTree()
      scheduleOcrIfNeeded()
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
    let prevPrefsJson = readToolPrefsJson()
    let rawPtr: UnsafeMutablePointer<CChar>? = key.withCString { keyPtr in
      code.withCString { codePtr in
        canvas_handle_key_down_json(h, keyPtr, codePtr, mods, nowMs, viewportW, viewportH)
      }
    }
    guard let ptr = rawPtr else { return false }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8),
      let outcome = try? JSONDecoder().decode(CanvasKeyOutcome.self, from: data)
    else { return false }
    if let toast = outcome.toast {
      toastController.show(toast)
    }
    if outcome.space_pan == true {
      isSpacePanning = true
      onNeedsRedraw?()
      return true
    }
    switch outcome.effect {
    case "open_palette":
      isPaletteOpen.toggle()
      return true
    case "edit_connector_label":
      refreshSelectionOverlay()
      setEditingConnector(selectionOverlay.selected_ids.first)
      return true
    case "handled", "export_trace":
      if readToolPrefsJson() != prevPrefsJson {
        hydratePrefsFromRust()
        scheduleSavePrefs()
      }
      refreshSelectionOverlay()
      refreshEditSession()
      refreshSemanticTree()
      scheduleOcrIfNeeded()
      flushSyncOutbox()
      onNeedsRedraw?()
      return true
    default:
      return outcome.toast != nil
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
    hydratePrefsFromRust()
    if id.hasPrefix("pen.") || id.hasPrefix("eraser.") || id == "editor.toggle_vim_mode" {
      scheduleSavePrefs()
    }
  }

  // MARK: - Tool & Preference Controls

  func setPrimaryInputCoarse(_ coarse: Bool) {
    guard let h = handle else { return }
    canvas_set_primary_input_coarse(h, coarse)
    refreshSelectionOverlay()
  }

  func setToolMode(_ mode: CanvasToolMode) {
    if editSession != nil {
      endEditing()
    }
    toolMode = mode
    if let h = handle {
      canvas_set_tool_mode(h, mode.rawValue)
    }
    reemitPresenceForToolChange()
    refreshSelectionOverlay()
    onNeedsRedraw?()
  }

  func toggleEraser() {
    if let h = handle {
      let raw = canvas_toggle_eraser(h)
      if let next = CanvasToolMode(rawValue: raw) {
        toolMode = next
        reemitPresenceForToolChange()
      }
    }
    onNeedsRedraw?()
  }

  func togglePreviousTool() {
    if let h = handle {
      let raw = canvas_toggle_previous_tool(h)
      if let next = CanvasToolMode(rawValue: raw) {
        toolMode = next
        reemitPresenceForToolChange()
      }
    }
    onNeedsRedraw?()
  }

  func selectPenPreset(_ index: Int) {
    if let h = handle {
      canvas_select_pen_preset(h, UInt8(max(0, min(2, index))))
    }
    hydratePrefsFromRust()
    scheduleSavePrefs()
    onNeedsRedraw?()
  }

  func setPenPresetWidth(_ index: Int, width: Float) {
    if let h = handle {
      canvas_set_pen_preset_width(h, UInt8(max(0, min(2, index))), max(1.0, min(24.0, width)))
    }
    hydratePrefsFromRust()
    scheduleSavePrefs()
    onNeedsRedraw?()
  }

  func selectEraserPreset(_ index: Int) {
    if let h = handle {
      canvas_select_eraser_preset(h, UInt8(max(0, min(2, index))))
    }
    hydratePrefsFromRust()
    scheduleSavePrefs()
    onNeedsRedraw?()
  }

  func setEraserPresetRadius(_ index: Int, radius: Float) {
    if let h = handle {
      canvas_set_eraser_preset_radius(h, UInt8(max(0, min(2, index))), max(4.0, min(64.0, radius)))
    }
    hydratePrefsFromRust()
    scheduleSavePrefs()
    onNeedsRedraw?()
  }

  func setEraserMode(_ mode: CanvasEraserMode) {
    if let h = handle {
      canvas_set_eraser_mode(h, mode.rawValue)
    }
    hydratePrefsFromRust()
    scheduleSavePrefs()
    onNeedsRedraw?()
  }

  func selectColor(_ index: Int) {
    guard index >= 0, index < colors.count else { return }
    if let h = handle {
      canvas_select_color(h, index)
    }
    hydratePrefsFromRust()
    scheduleSavePrefs()
    onNeedsRedraw?()
  }

  func addColor(_ color: Color) {
    let oklch = OklchColor.fromUIColor(UIColor(color))
    if let h = handle {
      _ = canvas_add_color_oklch(h, oklch.l, oklch.c, oklch.h)
    }
    hydratePrefsFromRust()
    scheduleSavePrefs()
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
    guard let h = handle else { return }
    canvas_pointer_down(h, x, y, tsMs, pressure)
    emitPresence(x: x, y: y, visible: true, force: true)
    onNeedsRedraw?()
  }

  func pointerMoveBatch(_ packed: [Double]) {
    guard let h = handle, packed.count >= 4 else { return }
    packed.withUnsafeBufferPointer { buf in
      if let base = buf.baseAddress {
        canvas_pointer_move_batch(h, base, buf.count)
      }
    }
    let lastX = packed[packed.count - 4]
    let lastY = packed[packed.count - 3]
    emitPresence(x: lastX, y: lastY, visible: true)
    onNeedsRedraw?()
  }

  func pointerUp(x: Double, y: Double, tsMs: Double, pressure: Float) {
    guard let h = handle else { return }
    canvas_pointer_up(h, x, y, tsMs, pressure)
    emitPresence(x: x, y: y, visible: true, force: true)
    refreshSemanticTree()
    scheduleOcrIfNeeded()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func pointerCancel() {
    if let h = handle {
      canvas_pointer_cancel(h)
    }
    clearPresence(force: true)
    refreshSelectionOverlay()
    onNeedsRedraw?()
  }

  func createCardCentered(viewportW: Double, viewportH: Double) {
    if let h = handle {
      _ = canvas_create_card_centered(h, viewportW, viewportH)
    }
    refreshSelectionOverlay()
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func undo() {
    if let h = handle {
      _ = canvas_undo(h)
    }
    refreshSelectionOverlay()
    refreshSemanticTree()
    scheduleOcrIfNeeded()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func redo() {
    if let h = handle {
      _ = canvas_redo(h)
    }
    refreshSelectionOverlay()
    refreshSemanticTree()
    scheduleOcrIfNeeded()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  // MARK: - Slice 4 Semantic Tree, Sandboxed Widgets & Background Vision OCR

  func refreshSemanticTree() {
    guard !isDisposed, let h = handle else {
      lastSemanticHash = nil
      if !semanticTree.reading_order.isEmpty {
        semanticTree = CanvasSemanticTree(reading_order: [])
      }
      return
    }
    let hash = canvas_semantic_hash(h)
    if hash == lastSemanticHash {
      return
    }
    lastSemanticHash = hash
    if hash == 0 {
      if !semanticTree.reading_order.isEmpty {
        semanticTree = CanvasSemanticTree(reading_order: [])
      }
      return
    }
    guard let ptr = canvas_semantic_tree_json(h) else {
      if !semanticTree.reading_order.isEmpty {
        semanticTree = CanvasSemanticTree(reading_order: [])
      }
      return
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8),
          let decoded = try? JSONDecoder().decode(CanvasSemanticTree.self, from: data)
    else { return }
    if decoded != semanticTree {
      semanticTree = decoded
    }
  }

  func refreshRenderedWidgets(viewportW: Double, viewportH: Double) {
    guard !isDisposed, let h = handle else {
      if !renderedWidgets.isEmpty { renderedWidgets = [] }
      if activeWidget != nil { activeWidget = nil }
      return
    }
    if let ptr = canvas_visible_widgets_json(h, viewportW, viewportH) {
      defer { canvas_free_string(ptr) }
      let json = String(cString: ptr)
      if let data = json.data(using: .utf8) {
        let decoded = (try? JSONDecoder().decode([CanvasRenderedWidget].self, from: data)) ?? []
        if decoded != renderedWidgets { renderedWidgets = decoded }
      }
    }
    if let sPtr = canvas_active_widget_session_json(h) {
      defer { canvas_free_string(sPtr) }
      let json = String(cString: sPtr)
      if let data = json.data(using: .utf8) {
        let decoded = try? JSONDecoder().decode(CanvasRenderedWidget?.self, from: data)
        if decoded != activeWidget { activeWidget = decoded }
      }
    }
  }

  @discardableResult
  func beginWidgetInteraction(atX x: Double, y: Double) -> Bool {
    guard !isDisposed, let h = handle else { return false }
    let z = max(0.02, min(32.0, lastCameraZoom))
    let worldX = lastCameraOriginX + x / z
    let worldY = lastCameraOriginY + y / z
    guard let ptr = canvas_begin_widget_interaction_at(h, worldX, worldY) else { return false }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8),
          let session = try? JSONDecoder().decode(CanvasRenderedWidget.self, from: data)
    else { return false }
    activeWidget = session
    widgetSandboxResetToken &+= 1
    isCapturingWidgetSnapshot = false
    refreshSelectionOverlay()
    refreshSemanticTree()
    onNeedsRedraw?()
    return true
  }

  @discardableResult
  func beginWidgetInteraction(nodeId: String) -> Bool {
    guard !isDisposed, let h = handle, let ptr = nodeId.withCString({ canvas_begin_widget_interaction(h, $0) }) else {
      return false
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8),
          let session = try? JSONDecoder().decode(CanvasRenderedWidget.self, from: data)
    else { return false }
    activeWidget = session
    widgetSandboxResetToken &+= 1
    isCapturingWidgetSnapshot = false
    refreshSelectionOverlay()
    refreshSemanticTree()
    onNeedsRedraw?()
    return true
  }

  func endWidgetInteraction() {
    guard !isDisposed else { return }
    if let h = handle {
      canvas_end_widget_interaction(h)
    }
    if activeWidget != nil { activeWidget = nil }
    widgetSandboxResetToken &+= 1
    isCapturingWidgetSnapshot = false
    refreshSelectionOverlay()
    refreshSemanticTree()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func requestWidgetDeactivateWithSnapshot() {
    guard !isDisposed, !isCapturingWidgetSnapshot else { return }
    guard let active = activeWidget else {
      endWidgetInteraction()
      return
    }
    guard let capture = captureActiveWidgetSnapshot else {
      endWidgetInteraction()
      return
    }
    let capturedToken = widgetSandboxResetToken
    isCapturingWidgetSnapshot = true
    capture { [weak self] dataUrl in
      guard let self, !self.isDisposed, self.widgetSandboxResetToken == capturedToken else { return }
      self.isCapturingWidgetSnapshot = false
      guard self.activeWidget == nil || self.activeWidget?.node_id == active.node_id else { return }
      let stillActive = self.activeWidget?.node_id == active.node_id
      if stillActive, let dataUrl, !dataUrl.isEmpty {
        self.updateWidgetRuntime(nodeId: active.node_id, snapshotDataUrl: dataUrl, errorMessage: nil)
      }
      if self.activeWidget == nil || stillActive {
        self.endWidgetInteraction()
      }
    }
  }

  func updateWidgetState(nodeId: String, stateJson: String, summary: String?) {
    guard !isDisposed, let h = handle else { return }
    let updated = nodeId.withCString { nid in
      stateJson.withCString { sJson in
        withOptionalCString(summary) { sumPtr in
          canvas_update_widget_state(h, nid, sJson, sumPtr)
        }
      }
    }
    if updated {
      refreshSemanticTree()
      flushSyncOutbox()
      onNeedsRedraw?()
    }
  }

  func updateWidgetRuntime(nodeId: String, snapshotDataUrl: String?, errorMessage: String?) {
    guard !isDisposed, let h = handle else { return }
    let updated = nodeId.withCString { nid in
      withOptionalCString(snapshotDataUrl) { snapPtr in
        withOptionalCString(errorMessage) { errPtr in
          canvas_update_widget_runtime(h, nid, snapPtr, errPtr)
        }
      }
    }
    if updated {
      refreshSemanticTree()
      flushSyncOutbox()
      onNeedsRedraw?()
    }
  }

  func failWidget(nodeId: String, message: String) {
    guard !isDisposed else { return }
    updateWidgetRuntime(nodeId: nodeId, snapshotDataUrl: nil, errorMessage: message)
    endWidgetInteraction()
  }

  func pendingOcrCount() -> Int {
    guard !isDisposed, let h = handle else { return 0 }
    return Int(canvas_pending_ocr_count(h))
  }

  func pendingOcrStrokes(limit: Int = 32) -> [CanvasPendingOcrStroke] {
    guard !isDisposed, let h = handle,
      let ptr = canvas_pending_ocr_strokes_limited_json(h, max(0, limit))
    else {
      return []
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8) else { return [] }
    return (try? JSONDecoder().decode([CanvasPendingOcrStroke].self, from: data)) ?? []
  }

  @discardableResult
  func applyInkOcr(_ payload: CanvasInkOcrPayload) -> Bool {
    guard !isDisposed,
      let h = handle,
      let data = try? JSONEncoder().encode(payload),
      let json = String(data: data, encoding: .utf8)
    else { return false }
    return json.withCString { canvas_apply_ink_ocr_json(h, $0) }
  }

  @discardableResult
  func applyInkOcrBatch(_ payloads: [CanvasInkOcrPayload]) -> Int {
    guard !isDisposed,
      !payloads.isEmpty,
      let h = handle,
      let data = try? JSONEncoder().encode(payloads),
      let json = String(data: data, encoding: .utf8)
    else { return 0 }
    return Int(json.withCString { canvas_apply_ink_ocr_batch_json(h, $0) })
  }

  /// Schedule bounded background Vision OCR in small chunks (<=32 strokes per atomic patch).
  /// Never re-serializes pending strokes while a chunk is already in flight, eliminating
  /// main-thread JSON storms on large imported handwriting boards.
  func scheduleOcrIfNeeded(initialDelayMs: Int = 750) {
    guard !isDisposed else { return }
    if ocrTask != nil {
      return
    }
    guard pendingOcrCount() > 0 else {
      return
    }
    ocrTask = Task(priority: .utility) { [weak self] in
      try? await Task.sleep(for: .milliseconds(initialDelayMs))
      guard !Task.isCancelled, let self, !self.isDisposed else { return }
      let chunk = self.pendingOcrStrokes(limit: 32)
      guard !chunk.isEmpty else {
        self.ocrTask = nil
        return
      }
      let results = await self.ocrService.recognize(strokes: chunk)
      guard !Task.isCancelled, !self.isDisposed else { return }
      let appliedCount = self.applyInkOcrBatch(results)
      self.ocrTask = nil
      if appliedCount > 0 {
        self.refreshSemanticTree()
        self.flushSyncOutbox()
        self.onNeedsRedraw?()
      }
      if !Task.isCancelled, !self.isDisposed, self.pendingOcrCount() > 0 {
        self.scheduleOcrIfNeeded(initialDelayMs: 350)
      }
    }
  }

  // MARK: - Media, Image Assets, DPR & Raw Dispatch

  func setDpr(_ dpr: Double) {
    guard !isDisposed, let h = handle, dpr.isFinite, dpr > 0, dpr != lastDpr else { return }
    lastDpr = dpr
    canvas_set_dpr(h, dpr)
  }

  func setMediaAssetStatus(sha256: String, pageIndex: UInt32?, status: String) {
    guard !isDisposed, let h = handle, !sha256.isEmpty else { return }
    sha256.withCString { shaPtr in
      status.withCString { statusPtr in
        canvas_set_media_asset_status(
          h,
          shaPtr,
          pageIndex != nil,
          pageIndex ?? 0,
          statusPtr
        )
      }
    }
  }

  func imageAssets(forEpoch epoch: UInt64) -> [CanvasImageAssetDescriptor] {
    guard !isDisposed, let h = handle else { return [] }
    if cachedImageAssetsEpoch == epoch {
      return cachedImageAssets
    }
    guard let ptr = canvas_image_assets_json(h) else {
      cachedImageAssetsEpoch = epoch
      cachedImageAssets = []
      return []
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    let decoded: [CanvasImageAssetDescriptor]
    if let data = json.data(using: .utf8),
      let items = try? JSONDecoder().decode([CanvasImageAssetDescriptor].self, from: data)
    {
      decoded = items
    } else {
      decoded = []
    }
    cachedImageAssetsEpoch = epoch
    cachedImageAssets = decoded
    return decoded
  }

  func inspectViewportJson() -> String? {
    guard !isDisposed, let h = handle, let ptr = canvas_inspect_viewport_json(h) else {
      return nil
    }
    defer { canvas_free_string(ptr) }
    return String(cString: ptr)
  }

  func inspectViewport() -> CanvasViewportInspection? {
    guard let json = inspectViewportJson(),
      let data = json.data(using: .utf8)
    else {
      return nil
    }
    return try? JSONDecoder().decode(CanvasViewportInspection.self, from: data)
  }

  @discardableResult
  func dispatchJson(_ commandJson: String) -> Bool {
    guard !isDisposed, let h = handle else { return false }
    let ok = commandJson.withCString { canvas_dispatch_json(h, $0) }
    if ok {
      refreshSelectionOverlay()
      refreshEditSession()
      refreshSemanticTree()
      flushSyncOutbox()
      onNeedsRedraw?()
    }
    return ok
  }

  @discardableResult
  func createMedia(
    items: [CanvasMediaCreateItem],
    screenPoint: CGPoint? = nil,
    gap: Double = 24.0,
    selectCreated: Bool = true
  ) -> [String] {
    guard !isDisposed, !items.isEmpty, let h = handle else { return [] }
    let req = CanvasMediaCreateRequest(
      items: items,
      screen_x: screenPoint.map { Double($0.x) },
      screen_y: screenPoint.map { Double($0.y) },
      gap: gap,
      select_created: selectCreated
    )
    guard let payloadData = try? JSONEncoder().encode(req),
      let payloadJson = String(data: payloadData, encoding: .utf8)
    else {
      return []
    }
    guard let ptr = payloadJson.withCString({ canvas_create_media_json(h, $0) }) else {
      return []
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8),
      let createdIds = try? JSONDecoder().decode([String].self, from: data),
      !createdIds.isEmpty
    else {
      return []
    }
    refreshSelectionOverlay()
    refreshEditSession()
    refreshSemanticTree()
    flushSyncOutbox()
    onNeedsRedraw?()
    return createdIds
  }

  func screenToWorld(_ point: CGPoint) -> CGPoint {
    let z = max(0.02, min(32.0, lastCameraZoom))
    return CGPoint(
      x: lastCameraOriginX + Double(point.x) / z,
      y: lastCameraOriginY + Double(point.y) / z
    )
  }

  func viewportCenterWorld(viewportW: Double, viewportH: Double) -> CGPoint {
    screenToWorld(CGPoint(x: viewportW * 0.5, y: viewportH * 0.5))
  }

  var needsRedraw: Bool {
    guard !isDisposed, let h = handle else { return false }
    return canvas_needs_redraw(h)
  }

  @discardableResult
  func takeNeedsRedraw() -> Bool {
    guard !isDisposed, let h = handle else { return false }
    return canvas_take_needs_redraw(h)
  }

  func requestRedraw() {
    onNeedsRedraw?()
  }

  func prepareFrame(
    viewportW: Double,
    viewportH: Double,
    dpr: Double? = nil,
    isDark: Bool = true
  ) -> CanvasFrameView {
    guard let h = handle else {
      return CanvasFrameView(
        origin_x: 0,
        origin_y: 0,
        zoom: 1,
        rect_ptr: nil,
        rect_float_len: 0,
        ink_ptr: nil,
        ink_float_len: 0,
        draw_op_ptr: nil,
        draw_op_float_len: 0,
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
        can_redo: false,
        glyph_ptr: nil,
        glyph_float_len: 0,
        slug_curve_ptr: nil,
        slug_curve_float_len: 0,
        slug_band_ptr: nil,
        slug_band_u32_len: 0,
        slug_epoch: 0,
        image_quad_ptr: nil,
        image_quad_float_len: 0,
        image_assets_epoch: 0
      )
    }
    if let dpr {
      setDpr(dpr)
    }
    canvas_set_theme_dark(h, isDark)
    let now = CACurrentMediaTime()
    let dt = min(max(now - lastPresenceStepTime, 0.0), 0.1)
    lastPresenceStepTime = now
    lastViewportW = viewportW
    lastViewportH = viewportH
    let step = canvas_step_presence(h, dt)
    let view = canvas_prepare_frame(h, viewportW, viewportH)
    lastCameraOriginX = view.origin_x
    lastCameraOriginY = view.origin_y
    lastCameraZoom = view.zoom
    let nextZoom = Int((view.zoom * 100.0).rounded())
    if nextZoom != zoomPercent { zoomPercent = nextZoom }
    let nextNodes = Int(view.node_count)
    if nextNodes != nodeCount { nodeCount = nextNodes }
    if let nextTool = CanvasToolMode(rawValue: view.tool_mode), nextTool != toolMode {
      toolMode = nextTool
      reemitPresenceForToolChange()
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
    if !renderedCards.isEmpty { renderedCards = [] }
    if editingSectionId != nil {
      refreshRenderedSections(viewportW: viewportW, viewportH: viewportH)
    } else if !renderedSections.isEmpty {
      renderedSections = []
    }
    if editingConnectorId != nil {
      refreshRenderedConnectors(viewportW: viewportW, viewportH: viewportH)
    } else if !renderedConnectors.isEmpty {
      renderedConnectors = []
    }
    let overlayFlags = canvas_frame_overlay_flags(h)
    if (overlayFlags & 1) != 0 || !renderedWidgets.isEmpty || activeWidget != nil {
      refreshRenderedWidgets(viewportW: viewportW, viewportH: viewportH)
    }
    let hasCachedSelectionChrome = selectionOverlay != .empty || mediaLockState != .none
    if (overlayFlags & 2) != 0 || hasCachedSelectionChrome {
      refreshSelectionOverlay()
    }
    if (overlayFlags & 4) != 0 || editSession != nil {
      refreshEditSession()
    }
    if !isInteractingForFrameBudget {
      refreshSemanticTree()
    }
    if (step & 1) != 0 {
      refreshRemotePeers()
    }
    let rustNeedsRedraw = canvas_take_needs_redraw(h)
    if (step & 1) != 0 || (step & 2) != 0 || rustNeedsRedraw {
      onNeedsRedraw?()
    }
    return view
  }

  func prepareFrameSnapshot(
    viewportW: Double,
    viewportH: Double,
    dpr: Double? = nil,
    isDark: Bool = true
  ) -> CanvasFrameSnapshot {
    let view = prepareFrame(viewportW: viewportW, viewportH: viewportH, dpr: dpr, isDark: isDark)
    return Self.snapshot(from: view)
  }

  func prepareSlugPass(
    _ slugPass: MetalSlugPass,
    viewportW: Double,
    viewportH: Double,
    dpr: Double? = nil,
    isDark: Bool = true
  ) -> CanvasFrameSnapshot {
    let view = prepareFrame(viewportW: viewportW, viewportH: viewportH, dpr: dpr, isDark: isDark)
    slugPass.prepareFrame(frame: view)
    return Self.snapshot(from: view)
  }

  func prepareImagePass(
    _ imagePass: MetalImagePass,
    viewportW: Double,
    viewportH: Double,
    dpr: Double? = nil,
    isDark: Bool = true
  ) -> CanvasFrameSnapshot {
    let view = prepareFrame(viewportW: viewportW, viewportH: viewportH, dpr: dpr, isDark: isDark)
    let assets =
      (view.image_assets_epoch > 0 || view.image_quad_float_len > 0)
      ? imageAssets(forEpoch: view.image_assets_epoch)
      : []
    imagePass.prepareFrame(frame: view, assets: assets)
    return Self.snapshot(from: view)
  }

  private static func snapshot(from view: CanvasFrameView) -> CanvasFrameSnapshot {
    CanvasFrameSnapshot(
      originX: view.origin_x,
      originY: view.origin_y,
      zoom: view.zoom,
      drawOps: copyFloats(view.draw_op_ptr, count: view.draw_op_float_len),
      rects: copyFloats(view.rect_ptr, count: view.rect_float_len),
      ink: copyFloats(view.ink_ptr, count: view.ink_float_len),
      glyphs: copyFloats(view.glyph_ptr, count: view.glyph_float_len),
      slugCurves: copyFloats(view.slug_curve_ptr, count: view.slug_curve_float_len),
      slugBands: copyUInt32s(view.slug_band_ptr, count: view.slug_band_u32_len),
      slugEpoch: view.slug_epoch,
      imageQuads: copyFloats(view.image_quad_ptr, count: view.image_quad_float_len),
      imageAssetsEpoch: view.image_assets_epoch,
      nodeCount: Int(view.node_count),
      canUndo: view.can_undo,
      canRedo: view.can_redo
    )
  }

  private static func copyFloats(_ ptr: UnsafePointer<Float>?, count: Int) -> [Float] {
    guard let ptr, count > 0 else { return [] }
    return Array(UnsafeBufferPointer(start: ptr, count: count))
  }

  private static func copyUInt32s(_ ptr: UnsafePointer<UInt32>?, count: Int) -> [UInt32] {
    guard let ptr, count > 0 else { return [] }
    return Array(UnsafeBufferPointer(start: ptr, count: count))
  }
}
