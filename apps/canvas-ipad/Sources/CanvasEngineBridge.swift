import Foundation
import GameController
import Observation
import QuartzCore
import SwiftUI
import UIKit

/// Safe Swift wrapper around the headless Rust `CanvasHandle` (`crates/canvas-ffi`).
@MainActor
@Observable
final class CanvasEngineBridge {
  struct MutationRefresh: OptionSet {
    let rawValue: UInt8
    static let selection = MutationRefresh(rawValue: 1 << 0)
    static let editSession = MutationRefresh(rawValue: 1 << 1)
    static let semantic = MutationRefresh(rawValue: 1 << 2)
    static let ocr = MutationRefresh(rawValue: 1 << 3)
    static let sync = MutationRefresh(rawValue: 1 << 4)
    static let invalidateWidgets = MutationRefresh(rawValue: 1 << 5)
    static let favicons = MutationRefresh(rawValue: 1 << 6)
    static let redraw = MutationRefresh(rawValue: 1 << 7)

    static let full: MutationRefresh = [.selection, .editSession, .semantic, .ocr, .sync, .redraw]
    static let document: MutationRefresh = [.selection, .editSession, .semantic, .sync, .redraw]
    static let widgetLifecycle: MutationRefresh = [.invalidateWidgets, .selection, .semantic, .sync, .redraw]
    static let widgetData: MutationRefresh = [.invalidateWidgets, .semantic, .sync, .redraw]
  }

  /// Desktop/Web-only actions with no native iPad counterpart (no CodeMirror Vim mode or Web file download).
  private static let unsupportedIPadActions: Set<String> = [
    "dev.export_trace",
    "editor.toggle_vim_mode",
  ]
  static let presenceThrottleSec: CFTimeInterval = 0.033
  static let presenceDeadbandPt: Double = 2.0

  @ObservationIgnored nonisolated(unsafe) var handle: OpaquePointer?
  var ffi: CanvasHandleFFI? { isDisposed ? nil : handle.map(CanvasHandleFFI.init) }
  @ObservationIgnored var onNeedsRedraw: (@MainActor () -> Void)?
  @ObservationIgnored var onBoardDeleted: (@MainActor (String) -> Void)?
  @ObservationIgnored var onBoardTitleChanged: (@MainActor (String) -> Void)?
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
  @ObservationIgnored var lastActivePenWidth: Float = 4.0
  @ObservationIgnored var lastActiveColorRgba: SIMD4<Float> = SIMD4<Float>(0.25, 0.45, 0.95, 1.0)
  @ObservationIgnored var lastViewportW: Double = 0
  @ObservationIgnored var lastViewportH: Double = 0
  @ObservationIgnored var lastDpr: Double = 0
  @ObservationIgnored var cachedImageAssetsEpoch: UInt64? = nil
  @ObservationIgnored var cachedImageAssets: [CanvasImageAssetDescriptor] = []
  @ObservationIgnored var captureActiveWidgetSnapshot: (@MainActor (@escaping @MainActor @Sendable (String?) -> Void) -> Void)?
  @ObservationIgnored var captureWidgetSnapshotOwnerId: ObjectIdentifier?
  @ObservationIgnored var isCapturingWidgetSnapshot = false
  @ObservationIgnored let liveWidgetTileBridge = LiveWidgetTileBridge()
  @ObservationIgnored var lastPresencePos: CGPoint?
  @ObservationIgnored var lastPresenceTool: CanvasToolMode?
  @ObservationIgnored var pendingLinkTapDown: CGPoint?
  @ObservationIgnored var cameraNav = BoardCameraNavigationState()
  @ObservationIgnored var allowCameraPersistence: Bool = false
  @ObservationIgnored var isPerfHudActive: Bool = false
  @ObservationIgnored var perfResetToken: Int = 0
  @ObservationIgnored var perfIssueContextProvider: (@MainActor () -> String?)?

  let boardId: String
  let toastController = CanvasToastController()

  var toolMode: CanvasToolMode = .select
  var syncStatus: CanvasSyncStatus = .offline
  var remotePeers: [ScreenPeerPresence] = []
  var renderedSections: [CanvasVisibleSection] = []
  var renderedWidgets: [CanvasRenderedWidget] = []
  var activeWidget: CanvasRenderedWidget? = nil
  var semanticTree: CanvasSemanticTree = CanvasSemanticTree(reading_order: [])
  var widgetSandboxResetToken: Int = 0
  var editingSectionId: String? = nil
  var renderedConnectors: [CanvasVisibleConnector] = []
  var editingConnectorId: String? = nil
  var editingWidgetTitleId: String? = nil
  var selectionOverlay: CanvasSelectionOverlay = .empty
  var mediaLockState: CanvasMediaLockState = .none
  var aspectLockState: CanvasMediaLockState = .none
  var editSession: CanvasEditSession? = nil
  var activeAgentTurn: ActiveAgentTurnState? = nil
  var commentOverlay: CanvasCommentOverlay = .empty
  var isCommentsDrawerOpen: Bool = false
  var commentsFilter: CanvasCommentFilterMode = .open
  var activeCommentId: String? = nil
  var activeCommentThread: CanvasCommentThread? = nil
  var draftCommentPin: DraftCommentPinState? = nil
  var commentThreads: [CanvasCommentThread] = []

  var isInlineTextEditing: Bool {
    editSession != nil || editingSectionId != nil || editingConnectorId != nil || editingWidgetTitleId != nil
  }

  var activeMediaLock: Bool? { mediaLockState.boolValue }
  var activeAspectLock: Bool? { aspectLockState.boolValue }

  var eraserMode: CanvasEraserMode = .vectorSplit
  var penPresets: [Float] = [2.0, 4.0, 8.0]
  var activePenPreset: Int = 1
  var highlighterPresets: [Float] = [16.0, 24.0, 40.0]
  var activeHighlighterPreset: Int = 1
  var eraserPresets: [Float] = [8.0, 16.0, 32.0]
  var activeEraserPreset: Int = 1
  var colors: [OklchColor] = []
  var activeColorIndex: Int = 0

  var isPaletteOpen: Bool = false
  var isUiHidden: Bool = false
  var isReadOnly: Bool = false
  var isSpacePanning: Bool = false
  var hasHardwareKeyboard: Bool = GCKeyboard.coalesced != nil

  var zoomPercent: Int = 100
  var nodeCount: Int = 0
  var isContentOffscreen: Bool = false
  var canUndo: Bool = false
  var canRedo: Bool = false
  var fps: Int = 120
  var isIdle: Bool = false
  var perfHud: PerfHudSnapshot = .empty

  func formatPerfIssueContext() -> String? { perfIssueContextProvider?() }

  func resetPerfMetrics() {
    perfResetToken &+= 1
    perfHud = PerfHudSnapshot(
      samples: [],
      refreshHz: perfHud.refreshHz,
      budgetMs: perfHud.budgetMs,
      hitchMsPerSec: 0.0,
      worst1sHitchMsPerSec: 0.0,
      p95InputMs: 0.0,
      lastGpuMs: 0.0,
      peakFrameMs: 0.0,
      stutterCount: 0,
      recentHitches: []
    )
  }

  func commitMutation(_ flags: MutationRefresh) {
    if flags.contains(.invalidateWidgets) { liveWidgetTileBridge.invalidateWidgetRefreshCache() }
    if flags.contains(.selection) { refreshSelectionOverlay() }
    if flags.contains(.editSession) { refreshEditSession() }
    if flags.contains(.semantic) { refreshSemanticTree() }
    if flags.contains(.favicons) { hydrateVisibleLinkFavicons() }
    if flags.contains(.ocr) { scheduleOcrIfNeeded() }
    if flags.contains(.sync) { flushSyncOutbox() }
    if flags.contains(.redraw) { onNeedsRedraw?() }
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
    handle = CanvasHandleFFI.create(boardId: boardId)
    registerBundledFonts()
    setPrimaryInputCoarse(Self.detectPrimaryInputCoarse())
    hydratePrefsFromRust()
    allowCameraPersistence = autoStartSync && !DebugShotScenario.isActive
    if let saved = cameraNav.configureForBoard(boardId: boardId, allowAutoFit: allowCameraPersistence) {
      ffi?.callVoid(
        "set_camera",
        ["origin_x": saved.originX, "origin_y": saved.originY, "zoom": saved.zoom]
      )
      zoomPercent = Int((saved.zoom * 100.0).rounded())
    }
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
      CanvasHandleFFI.destroy(h)
    }
  }

  // MARK: - Lifecycle, Fonts & Preferences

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
    guard let ffi, !key.isEmpty, !data.isEmpty else { return false }
    return ffi.registerFont(key: key, bytes: data)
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
    guard let ffi else { return false }
    let applied = ffi.call("apply_tool_prefs", ["prefs_json": json], as: Bool.self) ?? false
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
    persistCurrentCamera()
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
    pendingLinkTapDown = nil
    captureActiveWidgetSnapshot = nil
    captureWidgetSnapshotOwnerId = nil
    isCapturingWidgetSnapshot = false
    liveWidgetTileBridge.detach()
    syncClient?.stop()
    syncClient = nil
    let nc = NotificationCenter.default
    for observer in kbObservers {
      nc.removeObserver(observer)
    }
    kbObservers.removeAll()
    onNeedsRedraw = nil
    onBoardDeleted = nil
    onBoardTitleChanged = nil
    editSession = nil
    editingSectionId = nil
    editingConnectorId = nil
    editingWidgetTitleId = nil
    isPaletteOpen = false
    isUiHidden = false
    isSpacePanning = false
    commentOverlay = .empty
    isCommentsDrawerOpen = false
    activeCommentId = nil
    activeCommentThread = nil
    draftCommentPin = nil
    commentThreads = []
    toastController.dismiss()
    selectionOverlay = .empty
    mediaLockState = .none
    aspectLockState = .none
    lastDpr = 0
    cachedImageAssetsEpoch = nil
    cachedImageAssets = []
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
      CanvasHandleFFI.destroy(h)
    }
  }

  func readToolPrefsJson() -> String? {
    ffi?.callRaw("tool_prefs")
  }

  func hydratePrefsFromRust() {
    guard let snap = CanvasClientFFI.decodeJSON(CanvasToolPrefsSnapshot.self, from: readToolPrefsJson()) else {
      return
    }
    if snap.pen_presets.count >= 3 { penPresets = Array(snap.pen_presets.prefix(3)) }
    activePenPreset = max(0, min(2, snap.active_pen_preset))
    if snap.highlighter_presets.count >= 3 { highlighterPresets = Array(snap.highlighter_presets.prefix(3)) }
    activeHighlighterPreset = max(0, min(2, snap.active_highlighter_preset))
    if snap.eraser_presets.count >= 3 { eraserPresets = Array(snap.eraser_presets.prefix(3)) }
    activeEraserPreset = max(0, min(2, snap.active_eraser_preset))
    eraserMode = snap.eraser_mode == "whole_stroke" ? .wholeStroke : .vectorSplit
    if !snap.color_presets.isEmpty { colors = snap.color_presets }
    activeColorIndex = max(0, min(max(colors.count - 1, 0), snap.active_color_index))
  }

  var needsRedraw: Bool {
    ffi?.needsRedraw ?? false
  }

  @discardableResult
  func takeNeedsRedraw() -> Bool {
    ffi?.takeNeedsRedraw() ?? false
  }

  func requestRedraw() {
    onNeedsRedraw?()
  }

  // MARK: - Frame Preparation & Snapshots

  func prepareFrame(
    viewportW: Double,
    viewportH: Double,
    dpr: Double? = nil,
    isDark: Bool = true
  ) -> CanvasFrameView {
    guard let ffi else {
      var empty = CanvasFrameView()
      empty.zoom = 1
      empty.active_pen_width = 4
      empty.active_eraser_radius = 16
      empty.active_color_r = 0.25
      empty.active_color_g = 0.45
      empty.active_color_b = 0.95
      empty.active_color_a = 1
      return empty
    }
    if let dpr {
      setDpr(dpr)
    }
    ffi.setThemeDark(isDark)
    let now = CACurrentMediaTime()
    let dt = min(max(now - lastPresenceStepTime, 0.0), 0.1)
    lastPresenceStepTime = now
    lastViewportW = viewportW
    lastViewportH = viewportH
    let step = ffi.stepPresence(dt)
    var view = ffi.prepareFrame(viewportW: viewportW, viewportH: viewportH)
    if viewportW > 0, viewportH > 0, cameraNav.consumeAutoFitIfReady(nodeCount: Int(view.node_count)) {
      ffi.callVoid("fit_to_content", ["viewport_w": viewportW, "viewport_h": viewportH])
      view = ffi.prepareFrame(viewportW: viewportW, viewportH: viewportH)
      cameraNav.persistIfChanged(
        boardId: boardId,
        originX: view.origin_x,
        originY: view.origin_y,
        zoom: view.zoom,
        allowPersist: allowCameraPersistence
      )
    }
    lastCameraOriginX = view.origin_x
    lastCameraOriginY = view.origin_y
    lastCameraZoom = view.zoom
    if !isInteractingForFrameBudget {
      cameraNav.persistIfChanged(
        boardId: boardId,
        originX: view.origin_x,
        originY: view.origin_y,
        zoom: view.zoom,
        allowPersist: allowCameraPersistence
      )
    }
    let nextOffscreen = ffi.isContentOffscreen()
    if nextOffscreen != isContentOffscreen {
      isContentOffscreen = nextOffscreen
    }
    lastActivePenWidth = view.active_pen_width
    lastActiveColorRgba = SIMD4<Float>(
      view.active_color_r,
      view.active_color_g,
      view.active_color_b,
      view.active_color_a
    )
    updateZoomPercentThrottled(view.zoom, now: now)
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
    liveWidgetTileBridge.setCameraMoving(isInteractingForFrameBudget)
    let overlayFlags = ffi.frameOverlayFlags()
    if !isInteractingForFrameBudget {
      refreshSemanticTree()
    }
    refreshSelectionOverlayIfNeeded(frame: view, overlayFlags: overlayFlags, viewportW: viewportW, viewportH: viewportH)
    if (overlayFlags & 4) != 0 || editSession != nil {
      refreshEditSession()
    }
    refreshRenderedWidgetsIfNeeded(frame: view, overlayFlags: overlayFlags, viewportW: viewportW, viewportH: viewportH)
    refreshCommentsIfNeeded(overlayFlags: overlayFlags, viewportW: viewportW, viewportH: viewportH)
    if (step & 1) != 0 {
      refreshRemotePeers()
    }
    let rustNeedsRedraw = ffi.takeNeedsRedraw()
    if step != 0 || rustNeedsRedraw || ffi.stepPresence(0) != 0 {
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
    Self.snapshot(from: prepareFrame(viewportW: viewportW, viewportH: viewportH, dpr: dpr, isDark: isDark))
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
      drawOps: copyBuffer(view.draw_op_ptr, count: view.draw_op_float_len),
      rects: copyBuffer(view.rect_ptr, count: view.rect_float_len),
      ink: copyBuffer(view.ink_ptr, count: view.ink_float_len),
      glyphs: copyBuffer(view.glyph_ptr, count: view.glyph_float_len),
      slugCurves: copyBuffer(view.slug_curve_ptr, count: view.slug_curve_float_len),
      slugBands: copyBuffer(view.slug_band_ptr, count: view.slug_band_u32_len),
      slugEpoch: view.slug_epoch,
      imageQuads: copyBuffer(view.image_quad_ptr, count: view.image_quad_float_len),
      imageAssetsEpoch: view.image_assets_epoch,
      nodeCount: Int(view.node_count),
      canUndo: view.can_undo,
      canRedo: view.can_redo
    )
  }

  private static func copyBuffer<T>(_ ptr: UnsafePointer<T>?, count: Int) -> [T] {
    guard let ptr, count > 0 else { return [] }
    return Array(UnsafeBufferPointer(start: ptr, count: count))
  }

  // MARK: - Unified Action Registry & Hardware Keymap

  func searchActions(query: String) -> [CanvasActionDescriptor] {
    guard let ffi else { return [] }
    let decoded = ffi.call("search_actions", ["query": query, "is_apple": true], as: [CanvasActionDescriptor].self) ?? []
    return decoded.filter { !Self.unsupportedIPadActions.contains($0.id) }
  }

  @discardableResult
  private func applyOutcome(
    effect: String,
    handled: Bool,
    prefsChanged: Bool,
    toast: CanvasActionToast?,
    spacePan: Bool? = nil,
    matchHandledByEffect: Bool = false
  ) -> Bool {
    if let toast {
      toastController.show(toast)
    }
    if spacePan == true {
      isSpacePanning = true
      onNeedsRedraw?()
      return true
    }
    switch effect {
    case "open_palette":
      isPaletteOpen.toggle()
      return true
    case "toggle_ui":
      isUiHidden.toggle()
      return true
    case "toggle_comments_panel":
      toggleCommentsDrawer()
      return true
    case "edit_connector_label":
      refreshSelectionOverlay()
      setEditingConnector(selectionOverlay.selected_ids.first)
      return true
    default:
      let didHandle = matchHandledByEffect ? (effect == "handled" || effect == "export_trace") : handled
      if didHandle {
        if prefsChanged {
          hydratePrefsFromRust()
          scheduleSavePrefs()
        }
        commitMutation(.full)
        return true
      }
      return toast != nil
    }
  }

  func runAction(
    id: String,
    viewportW: Double,
    viewportH: Double,
    source: CanvasInvocationSource = .toolbar
  ) {
    guard let ffi, !Self.unsupportedIPadActions.contains(id) else { return }
    guard
      let outcome = ffi.call(
        "run_action_with_source",
        ["action_id": id, "source": source.rawValue, "viewport_w": viewportW, "viewport_h": viewportH],
        as: CanvasActionOutcome.self
      )
    else { return }
    applyOutcome(
      effect: outcome.effect,
      handled: outcome.handled,
      prefsChanged: outcome.prefs_changed,
      toast: outcome.toast
    )
  }

  func handleKeyDown(
    key: String,
    code: String,
    mods: UInt8,
    nowMs: Double,
    viewportW: Double,
    viewportH: Double
  ) -> Bool {
    guard let ffi else { return false }
    guard
      let outcome = ffi.call(
        "handle_key_down",
        ["key": key, "code": code, "mods": mods, "now_ms": nowMs, "viewport_w": viewportW, "viewport_h": viewportH],
        as: CanvasKeyOutcome.self
      )
    else { return false }
    return applyOutcome(
      effect: outcome.effect,
      handled: outcome.handled,
      prefsChanged: outcome.prefs_changed,
      toast: outcome.toast,
      spacePan: outcome.space_pan,
      matchHandledByEffect: true
    )
  }

  func handleKeyUp(code: String, nowMs: Double) -> Bool {
    guard let outcome = ffi?.call("handle_key_up", ["code": code, "now_ms": nowMs], as: CanvasKeyOutcome.self) else {
      return false
    }
    if outcome.space_pan == false {
      isSpacePanning = false
      onNeedsRedraw?()
      return true
    }
    if outcome.handled {
      onNeedsRedraw?()
      return true
    }
    return false
  }

  func setReadOnly(_ readOnly: Bool) {
    guard let ffi else { return }
    if isReadOnly != readOnly {
      isReadOnly = readOnly
    }
    ffi.callVoid("set_read_only", ["read_only": readOnly])
    if readOnly, activeWidget != nil {
      endWidgetInteraction()
    }
  }

  func hitTestSelectionHandle(atX x: Double, y: Double) -> Bool {
    ffi?.call("hit_test_selection_handle", ["screen_x": x, "screen_y": y], as: String.self) != nil
  }

  // MARK: - Tool, Preference & Camera Controls

  func setPrimaryInputCoarse(_ coarse: Bool) {
    guard let ffi else { return }
    ffi.callVoid("set_primary_input_coarse", ["coarse": coarse])
    refreshSelectionOverlay()
  }

  func setToolMode(_ mode: CanvasToolMode) {
    if editSession != nil {
      endEditing()
    }
    toolMode = mode
    ffi?.callVoid("set_tool_mode", ["mode": mode.rawValue])
    reemitPresenceForToolChange()
    refreshSelectionOverlay()
    onNeedsRedraw?()
  }

  func toggleEraser() {
    if let raw = ffi?.call("toggle_eraser", as: UInt8.self), let next = CanvasToolMode(rawValue: raw) {
      toolMode = next
      reemitPresenceForToolChange()
    }
    onNeedsRedraw?()
  }

  func togglePreviousTool() {
    if let raw = ffi?.call("toggle_previous_tool", as: UInt8.self), let next = CanvasToolMode(rawValue: raw) {
      toolMode = next
      reemitPresenceForToolChange()
    }
    onNeedsRedraw?()
  }

  private func mutatePrefs(_ apply: (CanvasHandleFFI) -> Void) {
    if let ffi { apply(ffi) }
    hydratePrefsFromRust()
    scheduleSavePrefs()
    onNeedsRedraw?()
  }

  func selectPenPreset(_ index: Int) {
    mutatePrefs { $0.callVoid("select_pen_preset", ["index": UInt8(max(0, min(2, index)))]) }
  }

  func setPenPresetWidth(_ index: Int, width: Float) {
    mutatePrefs {
      $0.callVoid("set_pen_preset_width", ["index": UInt8(max(0, min(2, index))), "width": max(1.0, min(24.0, width))])
    }
  }

  func selectHighlighterPreset(_ index: Int) {
    mutatePrefs { $0.callVoid("select_highlighter_preset", ["index": UInt8(max(0, min(2, index)))]) }
  }

  func setHighlighterPresetWidth(_ index: Int, width: Float) {
    mutatePrefs {
      $0.callVoid("set_highlighter_preset_width", ["index": UInt8(max(0, min(2, index))), "width": max(8.0, min(64.0, width))])
    }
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

  func selectEraserPreset(_ index: Int) {
    mutatePrefs { $0.callVoid("select_eraser_preset", ["index": UInt8(max(0, min(2, index)))]) }
  }

  func setEraserPresetRadius(_ index: Int, radius: Float) {
    mutatePrefs {
      $0.callVoid(
        "set_eraser_preset_radius",
        ["index": UInt8(max(0, min(2, index))), "radius": max(4.0, min(64.0, radius))]
      )
    }
  }

  func setEraserMode(_ mode: CanvasEraserMode) {
    mutatePrefs { $0.callVoid("set_eraser_mode", ["mode": mode.rawValue]) }
  }

  func selectColor(_ index: Int) {
    guard index >= 0, index < colors.count else { return }
    mutatePrefs { $0.callVoid("select_color", ["index": index]) }
  }

  func addColor(_ color: Color) {
    let oklch = OklchColor.fromUIColor(UIColor(color))
    mutatePrefs { $0.callVoid("add_color_oklch", ["l": oklch.l, "c": oklch.c, "h": oklch.h]) }
  }

  func pan(dx: Double, dy: Double) {
    cameraNav.markUserMoved()
    ffi?.pan(dx: dx, dy: dy)
    onNeedsRedraw?()
  }

  func zoom(anchorX: Double, anchorY: Double, factor: Double) {
    cameraNav.markUserMoved()
    ffi?.zoom(anchorX: anchorX, anchorY: anchorY, factor: factor)
    onNeedsRedraw?()
  }

  private func runCameraAction(_ id: String) {
    cameraNav.markUserMoved()
    runAction(
      id: id,
      viewportW: lastViewportW > 0 ? lastViewportW : 1280,
      viewportH: lastViewportH > 0 ? lastViewportH : 800
    )
    persistCurrentCamera()
  }

  func resetCamera() {
    runCameraAction("view.zoom_reset")
    zoomPercent = 100
  }

  func fitToContent() {
    runCameraAction("view.zoom_fit")
  }

  func fitToSelection() {
    runCameraAction("view.zoom_selection")
  }

  func persistCurrentCamera() {
    cameraNav.persistIfChanged(
      boardId: boardId,
      originX: lastCameraOriginX,
      originY: lastCameraOriginY,
      zoom: lastCameraZoom,
      allowPersist: allowCameraPersistence
    )
  }

  func pointerCancel() {
    ffi?.pointerCancel()
    clearPresence(force: true)
    refreshSelectionOverlay()
    onNeedsRedraw?()
  }

  func createCardCentered(viewportW: Double, viewportH: Double) {
    ffi?.callVoid("create_card_centered", ["viewport_w": viewportW, "viewport_h": viewportH])
    commitMutation([.selection, .editSession, .sync, .redraw])
  }

  func undo() {
    ffi?.callVoid("undo")
    commitMutation(.full)
  }

  func redo() {
    ffi?.callVoid("redo")
    commitMutation(.full)
  }

  func setHtmlInCanvasEnabled(_ enabled: Bool) {
    ffi?.callVoid("set_html_in_canvas_enabled", ["enabled": enabled])
    onNeedsRedraw?()
  }

  // MARK: - Authoritative Sync, Presence & Background Vision OCR

  func setClientIdentity(clientId: String, displayName: String, clientKind: String = "ipad") {
    ffi?.callVoid(
      "set_client_identity",
      ["client_id": clientId, "display_name": displayName, "client_kind": clientKind]
    )
  }

  func syncConnected() {
    ffi?.callVoid("sync_connected")
  }

  func syncDisconnected() {
    lastPresencePos = nil
    lastPresenceTool = nil
    ffi?.callVoid("sync_disconnected")
  }

  func drainSyncOutbox() -> [String] {
    guard let ffi,
      let data = ffi.callRaw("drain_sync_outbox")?.data(using: .utf8),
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
    guard let ffi else { return false }
    let changed = ffi.call("receive_sync_msg", ["msg_json": raw], as: Bool.self) ?? false
    if changed {
      afterSyncMutation(ffi: ffi)
      recordAgentTurnIfPresent(in: raw)
    }
    return changed
  }

  private struct AgentTurnWire: Decodable {
    let turn_id: String
    let op_count: Int
  }

  private func recordAgentTurnIfPresent(in raw: String) {
    guard raw.contains("\"agent_turn\""),
      let parsed = CanvasClientFFI.staticCall("extract_agent_turn", ["raw": raw], as: AgentTurnWire.self)
    else { return }
    let turnId = parsed.turn_id
    let opsLen = max(1, parsed.op_count)
    let nextCount = activeAgentTurn?.turnId == turnId ? (activeAgentTurn?.opCount ?? 0) + opsLen : opsLen
    activeAgentTurn = ActiveAgentTurnState(turnId: turnId, opCount: nextCount, undoing: false)
    agentTurnDismissTask?.cancel()
    agentTurnDismissTask = Task { [weak self] in
      try? await Task.sleep(for: .seconds(15))
      guard !Task.isCancelled else { return }
      self?.activeAgentTurn = nil
    }
  }

  func dismissAgentTurn() {
    agentTurnDismissTask?.cancel()
    agentTurnDismissTask = nil
    activeAgentTurn = nil
  }

  func undoActiveAgentTurn() {
    guard let current = activeAgentTurn, !current.undoing else { return }
    agentTurnDismissTask?.cancel()
    activeAgentTurn = ActiveAgentTurnState(turnId: current.turnId, opCount: current.opCount, undoing: true)
    let targetBoardId = boardId
    let turnId = current.turnId
    Task { [weak self] in
      do {
        _ = try await WorkspaceAPIClient().undoAgentTurn(boardId: targetBoardId, agentTurn: turnId)
        guard let self else { return }
        self.dismissAgentTurn()
        self.toastController.show(
          CanvasActionToast(
            copy_id: "toast.agent_turn_undone",
            variant: nil,
            fallback: "Undid agent changes",
            tone: .neutral
          )
        )
      } catch {
        guard let self, self.activeAgentTurn?.turnId == turnId else { return }
        self.activeAgentTurn = ActiveAgentTurnState(turnId: turnId, opCount: current.opCount, undoing: false)
      }
    }
  }

  /// Decode and apply a `CANV1` (`postcard` + `lz4_flex`) binary board snapshot.
  @discardableResult
  func receiveSnapshotBin(_ data: Data) -> Bool {
    guard let ffi, !data.isEmpty else { return false }
    let changed = ffi.receiveSnapshotBin(data)
    if changed {
      afterSyncMutation(ffi: ffi)
      refreshRemotePeers()
      onNeedsRedraw?()
    }
    return changed
  }

  /// Export the current synced authoritative board state as `CANV1` binary bytes for disk caching.
  func exportSnapshotBin() -> Data? {
    ffi?.exportSnapshotBin()
  }

  func lastSeenSeq() -> UInt64 {
    ffi?.lastSeenSeq() ?? 0
  }

  func afterSyncMutation(ffi: CanvasHandleFFI) {
    liveWidgetTileBridge.invalidateWidgetRefreshCache()
    if activeWidget != nil, let decoded = ffi.call("active_widget_session", as: CanvasRenderedWidget?.self),
      decoded != activeWidget
    {
      activeWidget = decoded
      if decoded == nil {
        widgetSandboxResetToken &+= 1
        isCapturingWidgetSnapshot = false
      }
    }
    if editSession != nil {
      refreshEditSession()
    }
    refreshSemanticTree()
    scheduleOcrIfNeeded()
  }

  func refreshRemotePeers() {
    guard let ffi else {
      remotePeers = []
      return
    }
    remotePeers = ffi.call("remote_peers_screen", as: [ScreenPeerPresence].self) ?? []
  }

  func flushSyncOutbox() {
    syncClient?.flushOutbox()
  }

  func emitPresence(x: Double, y: Double, visible: Bool, force: Bool = false) {
    guard let ffi else { return }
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
    ffi.queuePresence(screenX: x, screenY: y, visible: visible)
    flushSyncOutbox()
  }

  func resetPresenceStepClock() {
    lastPresenceStepTime = CACurrentMediaTime()
  }

  func clearPresence(force: Bool = false) {
    emitPresence(x: 0, y: 0, visible: false, force: force)
  }

  func reemitPresenceForToolChange() {
    guard let pos = lastPresencePos, lastPresenceTool != toolMode else { return }
    emitPresence(x: pos.x, y: pos.y, visible: true, force: true)
  }

  func pendingOcrCount() -> Int {
    ffi?.call("pending_ocr_count", as: Int.self) ?? 0
  }

  func pendingOcrStrokes(limit: Int = 32) -> [CanvasPendingOcrStroke] {
    ffi?.call("pending_ocr_strokes_limited", ["max_strokes": max(0, limit)], as: [CanvasPendingOcrStroke].self) ?? []
  }

  @discardableResult
  func applyInkOcr(_ payload: CanvasInkOcrPayload) -> Bool {
    ffi?.callEncodable("apply_ink_ocr", argKey: "payload_json", payload, as: Bool.self) ?? false
  }

  @discardableResult
  func applyInkOcrBatch(_ payloads: [CanvasInkOcrPayload]) -> Int {
    guard !payloads.isEmpty else { return 0 }
    return ffi?.callEncodable("apply_ink_ocr_batch", argKey: "payload_json", payloads, as: Int.self) ?? 0
  }

  /// Schedule bounded background Vision OCR in small chunks (<=32 strokes per atomic patch).
  /// Never re-serializes pending strokes while a chunk is already in flight, eliminating
  /// main-thread JSON storms on large imported handwriting boards.
  func scheduleOcrIfNeeded(initialDelayMs: Int = 750) {
    guard !isDisposed else { return }
    if ocrTask != nil { return }
    guard pendingOcrCount() > 0 else { return }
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
        self.commitMutation([.semantic, .sync, .redraw])
      }
      if !Task.isCancelled, !self.isDisposed, self.pendingOcrCount() > 0 {
        self.scheduleOcrIfNeeded(initialDelayMs: 350)
      }
    }
  }
}
