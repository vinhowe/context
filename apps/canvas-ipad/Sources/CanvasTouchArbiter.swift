import Foundation

enum CanvasTouchKind: Equatable, Sendable {
  case direct
  case pencil
  case indirectPointer
}

enum CanvasTouchPhase: Equatable, Sendable {
  case active
  case ended
}

struct CanvasTouchSnapshot<TouchID: Hashable & Sendable>: Equatable, Sendable {
  let id: TouchID
  let kind: CanvasTouchKind
  let phase: CanvasTouchPhase
}

enum CanvasTouchBeganDecision<TouchID: Hashable & Sendable>: Equatable, Sendable {
  case ignore
  case deferToMultiTouch(cancelExisting: Bool)
  case begin(id: TouchID, kind: CanvasTouchKind, forcePan: Bool, cancelExisting: Bool)
}

enum CanvasTouchEndDecision: Equatable, Sendable {
  case ignore
  case commit
  case cancel
}

/// Pure, modality-aware touch arbiter enforcing Apple Pencil priority over resting palms and
/// preventing accidental cancellation of in-progress Pencil ink strokes.
struct CanvasTouchArbiter<TouchID: Hashable & Sendable>: Sendable {
  private(set) var activeId: TouchID?
  private(set) var activeKind: CanvasTouchKind?
  private(set) var activeIsInkStroke: Bool = false
  private(set) var seenApplePencil: Bool = false

  var isActivePencil: Bool {
    activeId != nil && activeKind == .pencil
  }

  /// Decide whether a touch-based navigation recognizer (`pan` / `pinch`) may receive `touchKind`.
  func shouldNavigationRecognizerReceive(touchKind: CanvasTouchKind) -> Bool {
    touchKind != .pencil && !isActivePencil
  }

  /// Decide whether the double-tap-to-edit recognizer may receive a touch in `toolMode`.
  func shouldDoubleTapReceive(toolMode: CanvasToolMode) -> Bool {
    toolMode == .select
  }

  mutating func onTouchesBegan(
    began: [CanvasTouchSnapshot<TouchID>],
    allTouches: [CanvasTouchSnapshot<TouchID>],
    activePhase: CanvasTouchPhase?,
    toolMode: CanvasToolMode
  ) -> CanvasTouchBeganDecision<TouchID> {
    if began.contains(where: { $0.kind == .pencil }) {
      seenApplePencil = true
    }

    var staleCancelled = false
    if let current = activeId {
      let ended = activePhase == .ended
      let missingFromEvent = activeKind != .pencil && !allTouches.contains(where: { $0.id == current })
      if ended || missingFromEvent {
        clearActive()
        staleCancelled = true
      }
    }

    // An active Apple Pencil stroke owns the canvas until it lifts; resting palms never cancel it.
    if isActivePencil {
      return .ignore
    }

    // An incoming Apple Pencil touch always preempts resting palm/finger touches regardless of touch count.
    if let pencil = began.first(where: { $0.kind == .pencil && $0.phase == .active }) {
      let preempted = activeId != nil || staleCancelled
      let nextToolIsInk = toolMode == .hand || toolMode.isInkLike
      setActive(id: pencil.id, kind: .pencil, isInkStroke: nextToolIsInk)
      return .begin(id: pencil.id, kind: .pencil, forcePan: false, cancelExisting: preempted)
    }

    let liveNonPencilCount = allTouches.filter { $0.kind != .pencil && $0.phase == .active }.count
    if liveNonPencilCount > 1 {
      let hadActive = activeId != nil || staleCancelled
      clearActive()
      return .deferToMultiTouch(cancelExisting: hadActive)
    }

    guard activeId == nil, let touch = began.first(where: { $0.phase == .active }) else {
      return staleCancelled ? .deferToMultiTouch(cancelExisting: true) : .ignore
    }

    let forcePan = seenApplePencil && touch.kind == .direct && (toolMode.isInkLike || toolMode == .eraser)
    let isInkStroke = !forcePan && toolMode.isInkLike
    setActive(id: touch.id, kind: touch.kind, isInkStroke: isInkStroke)
    return .begin(id: touch.id, kind: touch.kind, forcePan: forcePan, cancelExisting: staleCancelled)
  }

  mutating func onTouchesEnded(
    endedIds: Set<TouchID>,
    cancelSubSlopMenuDrag: Bool
  ) -> CanvasTouchEndDecision {
    guard let current = activeId, endedIds.contains(current) else {
      return .ignore
    }
    clearActive()
    return cancelSubSlopMenuDrag ? .cancel : .commit
  }

  mutating func onTouchesCancelled(cancelledIds: Set<TouchID>) -> CanvasTouchEndDecision {
    guard let current = activeId, cancelledIds.contains(current) else {
      return .ignore
    }
    let preservePencilInk = (activeKind == .pencil) && activeIsInkStroke
    clearActive()
    return preservePencilInk ? .commit : .cancel
  }

  mutating func resetActive() {
    clearActive()
  }

  private mutating func setActive(id: TouchID, kind: CanvasTouchKind, isInkStroke: Bool) {
    activeId = id
    activeKind = kind
    activeIsInkStroke = isInkStroke
  }

  private mutating func clearActive() {
    activeId = nil
    activeKind = nil
    activeIsInkStroke = false
  }
}
