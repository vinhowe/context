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
  static let presenceThrottleSec: CFTimeInterval = 0.033
  static let presenceDeadbandPt: Double = 2.0
  let boardId: String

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

  var isInlineTextEditing: Bool {
    editSession != nil || editingSectionId != nil || editingConnectorId != nil || editingWidgetTitleId != nil
  }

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
  let toastController = CanvasToastController()

  var zoomPercent: Int = 100
  var nodeCount: Int = 0
  var isContentOffscreen: Bool = false
  var canUndo: Bool = false
  var canRedo: Bool = false
  @ObservationIgnored var cameraNav = BoardCameraNavigationState()
  @ObservationIgnored var allowCameraPersistence: Bool = false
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

  func formatPerfIssueContext() -> String? { perfIssueContextProvider?() }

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
    toastController.dismiss()
    selectionOverlay = .empty
    mediaLockState = .none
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
    if (step & 1) != 0 {
      refreshRemotePeers()
    }
    let rustNeedsRedraw = ffi.takeNeedsRedraw()
    if step != 0 || rustNeedsRedraw || ffi.stepPresence(0) != 0 {
      onNeedsRedraw?()
    }
    return view
  }
}
