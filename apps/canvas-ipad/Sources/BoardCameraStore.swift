import Foundation

/// Persisted viewport camera for one Canvas board on this device.
struct SavedBoardCamera: Codable, Equatable, Sendable {
  let originX: Double
  let originY: Double
  let zoom: Double
  let updatedAtMs: Double

  var isValid: Bool {
    originX.isFinite && originY.isFinite && zoom.isFinite && zoom > 0
  }

  func isNearlyEqual(to other: SavedBoardCamera) -> Bool {
    abs(originX - other.originX) < 0.5
      && abs(originY - other.originY) < 0.5
      && abs(zoom - other.zoom) < 0.0005
  }
}

/// Bounded LRU persistence of per-board cameras in `UserDefaults`.
enum BoardCameraStore {
  static let defaultsKey = "context.canvas.board_cameras.v1"
  static let maxSavedBoards = 64

  static func load(boardId: String, defaults: UserDefaults = .standard) -> SavedBoardCamera? {
    let cleanId = boardId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !cleanId.isEmpty else { return nil }
    guard let entry = readMap(defaults: defaults)[cleanId], entry.isValid else { return nil }
    return entry
  }

  static func save(
    boardId: String,
    originX: Double,
    originY: Double,
    zoom: Double,
    nowMs: Double = Date().timeIntervalSince1970 * 1000.0,
    defaults: UserDefaults = .standard
  ) {
    let cleanId = boardId.trimmingCharacters(in: .whitespacesAndNewlines)
    let entry = SavedBoardCamera(originX: originX, originY: originY, zoom: zoom, updatedAtMs: nowMs)
    guard !cleanId.isEmpty, entry.isValid else { return }
    var map = readMap(defaults: defaults)
    map[cleanId] = entry
    if map.count > maxSavedBoards {
      let kept = map.sorted { $0.value.updatedAtMs > $1.value.updatedAtMs }.prefix(maxSavedBoards)
      map = Dictionary(uniqueKeysWithValues: kept.map { ($0.key, $0.value) })
    }
    if let data = try? JSONEncoder().encode(map) {
      defaults.set(data, forKey: defaultsKey)
    }
  }

  private static func readMap(defaults: UserDefaults) -> [String: SavedBoardCamera] {
    guard let data = defaults.data(forKey: defaultsKey),
      let decoded = try? JSONDecoder().decode([String: SavedBoardCamera].self, from: data)
    else { return [:] }
    return decoded.filter { !$0.key.isEmpty && $0.value.isValid }
  }
}

/// Per-board first-open auto-fit & settled-camera persistence state machine for `CanvasEngineBridge`.
struct BoardCameraNavigationState: Sendable {
  private(set) var needsInitialAutoFit: Bool = false
  private(set) var userMovedCamera: Bool = false
  private(set) var lastSaved: SavedBoardCamera?

  mutating func configureForBoard(
    boardId: String,
    allowAutoFit: Bool,
    defaults: UserDefaults = .standard
  ) -> SavedBoardCamera? {
    userMovedCamera = false
    lastSaved = nil
    guard allowAutoFit else {
      needsInitialAutoFit = false
      return nil
    }
    if let saved = BoardCameraStore.load(boardId: boardId, defaults: defaults) {
      needsInitialAutoFit = false
      lastSaved = saved
      return saved
    }
    needsInitialAutoFit = true
    return nil
  }

  mutating func markUserMoved() {
    userMovedCamera = true
    needsInitialAutoFit = false
  }

  mutating func consumeAutoFitIfReady(nodeCount: Int) -> Bool {
    guard needsInitialAutoFit, !userMovedCamera, nodeCount > 0 else { return false }
    needsInitialAutoFit = false
    return true
  }

  mutating func persistIfChanged(
    boardId: String,
    originX: Double,
    originY: Double,
    zoom: Double,
    allowPersist: Bool,
    nowMs: Double = Date().timeIntervalSince1970 * 1000.0,
    defaults: UserDefaults = .standard
  ) {
    guard allowPersist, !needsInitialAutoFit else { return }
    let next = SavedBoardCamera(originX: originX, originY: originY, zoom: zoom, updatedAtMs: nowMs)
    guard next.isValid else { return }
    if let prev = lastSaved, prev.isNearlyEqual(to: next) { return }
    BoardCameraStore.save(
      boardId: boardId,
      originX: originX,
      originY: originY,
      zoom: zoom,
      nowMs: nowMs,
      defaults: defaults
    )
    lastSaved = next
  }
}
