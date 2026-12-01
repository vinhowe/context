import Foundation
import GameController
import Observation
import SwiftUI
import UIKit

struct ActiveAgentTurnState: Equatable, Sendable {
  let turnId: String
  var opCount: Int
  var undoing: Bool = false
}

/// Safe Swift wrapper around the headless Rust `CanvasHandle` (`crates/canvas-ffi`).
@MainActor
@Observable
final class CanvasEngineBridge {
  @ObservationIgnored nonisolated(unsafe) var handle: OpaquePointer?
  @ObservationIgnored var onNeedsRedraw: (@MainActor () -> Void)?
  @ObservationIgnored var onBoardDeleted: (@MainActor (String) -> Void)?
  @ObservationIgnored var isDisposed = false
  @ObservationIgnored var hasStartedSync = false
  @ObservationIgnored private var kbObservers: [NSObjectProtocol] = []
  @ObservationIgnored var syncClient: CanvasSyncClient?
  @ObservationIgnored var prefsLoadTask: Task<Void, Never>?
  @ObservationIgnored var prefsSaveTask: Task<Void, Never>?
  @ObservationIgnored var lastPresenceStepTime: CFTimeInterval = CACurrentMediaTime()
  @ObservationIgnored var lastPresenceSendTime: CFTimeInterval = 0
  @ObservationIgnored let ocrService = VisionOCRService()
  @ObservationIgnored var ocrTask: Task<Void, Never>?
  @ObservationIgnored var agentTurnDismissTask: Task<Void, Never>?
  @ObservationIgnored var isInteractingForFrameBudget = false
  @ObservationIgnored var lastSemanticHash: UInt64? = nil
  @ObservationIgnored var lastCameraOriginX: Double = 0
  @ObservationIgnored var lastCameraOriginY: Double = 0
  @ObservationIgnored var lastCameraZoom: Double = 1.0
  @ObservationIgnored var lastViewportW: Double = 0
  @ObservationIgnored var lastViewportH: Double = 0
  @ObservationIgnored var lastDpr: Double = 0
  @ObservationIgnored private var cachedImageAssetsEpoch: UInt64? = nil
  @ObservationIgnored private var cachedImageAssets: [CanvasImageAssetDescriptor] = []
  @ObservationIgnored var captureActiveWidgetSnapshot: (@MainActor (@escaping @MainActor @Sendable (String?) -> Void) -> Void)?
  @ObservationIgnored var captureWidgetSnapshotOwnerId: ObjectIdentifier?
  @ObservationIgnored var isCapturingWidgetSnapshot = false
  @ObservationIgnored var lastPresencePos: CGPoint?
  @ObservationIgnored var lastPresenceTool: CanvasToolMode?
  static let presenceThrottleSec: CFTimeInterval = 0.033
  static let presenceDeadbandPt: Double = 2.0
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
  var editingSectionId: String? = nil
  var renderedConnectors: [CanvasVisibleConnector] = []
  var editingConnectorId: String? = nil
  var selectionOverlay: CanvasSelectionOverlay = .empty
  var mediaLockState: CanvasMediaLockState = .none
  var aspectLockState: CanvasMediaLockState = .none
  var editSession: CanvasEditSession? = nil
  var activeAgentTurn: ActiveAgentTurnState? = nil

  var activeMediaLock: Bool? {
    switch mediaLockState {
    case .locked: return true
    case .unlocked: return false
    case .none, .mixed: return nil
    }
  }

  var activeAspectLock: Bool? {
    switch aspectLockState {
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
  var refreshHz: Int = 120
  var budgetMs: Double = 8.33
  var hitchMsPerSec: Double = 0.0
  var worst1sHitchMsPerSec: Double = 0.0
  var p95InputMs: Double = 0.0
  var lastGpuMs: Double = 0.0
  var frameGapsMs: [Float] = []
  var peakFrameMs: Double = 0.0
  var stutterCount: Int = 0
  var recentHitches: [PerfHitchSample] = []
  @ObservationIgnored var isPerfHudActive: Bool = false
  @ObservationIgnored var perfResetToken: Int = 0
  @ObservationIgnored var perfIssueContextProvider: (@MainActor () -> String?)?

  func formatPerfIssueContext() -> String? {
    perfIssueContextProvider?()
  }

  func resetPerfMetrics() {
    perfResetToken &+= 1
    frameGapsMs = []
    peakFrameMs = 0.0
    stutterCount = 0
    hitchMsPerSec = 0.0
    worst1sHitchMsPerSec = 0.0
    p95InputMs = 0.0
    lastGpuMs = 0.0
    recentHitches = []
  }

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

  deinit {
    if let h = handle {
      canvas_destroy(h)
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
    agentTurnDismissTask?.cancel()
    agentTurnDismissTask = nil
    activeAgentTurn = nil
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

  func readToolPrefsJson() -> String? {
    guard let h = handle, let ptr = canvas_tool_prefs_json(h) else { return nil }
    defer { canvas_free_string(ptr) }
    return String(cString: ptr)
  }

  func hydratePrefsFromRust() {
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

  func loadRemotePrefs() async {
    guard !isDisposed, let client = syncClient, let json = await client.loadToolPrefsJson() else {
      return
    }
    guard !Task.isCancelled, !isDisposed else { return }
    _ = applyToolPrefsJson(json)
  }

  func scheduleSavePrefs() {
    guard let json = readToolPrefsJson() else { return }
    prefsSaveTask?.cancel()
    prefsSaveTask = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(250))
      guard !Task.isCancelled else { return }
      await self?.syncClient?.saveToolPrefsJson(json)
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
