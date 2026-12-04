import Foundation
import UIKit

/// Mirror of Rust `canvas_engine::ScreenPeerPresence` returned by `canvas_remote_peers_screen_json`.
struct ScreenPeerPresence: Codable, Identifiable, Equatable, Sendable {
  let client_id: String
  let display_name: String
  let is_agent: Bool
  let client_kind: String
  let screen_x: Double?
  let screen_y: Double?
  let tool: String
  let hue: Float

  var id: String { client_id }

  var clientKindIcon: ContextIconName {
    switch client_kind {
    case "ipad": return .tablet
    case "desktop": return .laptop
    case "agent": return .cpu
    case "guest": return .user
    default: return .globe
    }
  }

  enum CodingKeys: String, CodingKey {
    case client_id, display_name, is_agent, client_kind, screen_x, screen_y, tool, hue
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    client_id = try container.decode(String.self, forKey: .client_id)
    display_name = try container.decode(String.self, forKey: .display_name)
    is_agent = try container.decode(Bool.self, forKey: .is_agent)
    client_kind =
      try container.decodeIfPresent(String.self, forKey: .client_kind)
      ?? (is_agent ? "agent" : "web")
    screen_x = try container.decodeIfPresent(Double.self, forKey: .screen_x)
    screen_y = try container.decodeIfPresent(Double.self, forKey: .screen_y)
    tool = try container.decode(String.self, forKey: .tool)
    hue = try container.decode(Float.self, forKey: .hue)
  }
}

enum CanvasSyncStatus: Equatable, Sendable {
  case offline
  case online
}

private final class WebSocketSessionDelegate: NSObject, URLSessionWebSocketDelegate,
  @unchecked Sendable
{
  private let onOpen: @Sendable (ObjectIdentifier) -> Void
  private let onCloseCode: @Sendable (ObjectIdentifier, Int) -> Void
  private let onHTTPStatus: @Sendable (ObjectIdentifier, Int) -> Void

  init(
    onOpen: @escaping @Sendable (ObjectIdentifier) -> Void,
    onCloseCode: @escaping @Sendable (ObjectIdentifier, Int) -> Void,
    onHTTPStatus: @escaping @Sendable (ObjectIdentifier, Int) -> Void
  ) {
    self.onOpen = onOpen
    self.onCloseCode = onCloseCode
    self.onHTTPStatus = onHTTPStatus
  }

  func urlSession(
    _ session: URLSession,
    webSocketTask: URLSessionWebSocketTask,
    didOpenWithProtocol protocol: String?
  ) {
    onOpen(ObjectIdentifier(webSocketTask))
  }

  func urlSession(
    _ session: URLSession,
    webSocketTask: URLSessionWebSocketTask,
    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
    reason: Data?
  ) {
    onCloseCode(ObjectIdentifier(webSocketTask), closeCode.rawValue)
  }

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    didCompleteWithError error: Error?
  ) {
    if let http = task.response as? HTTPURLResponse {
      onHTTPStatus(ObjectIdentifier(task), http.statusCode)
    }
  }
}

/// Thin native `URLSessionWebSocketTask` transport driving Rust's sans-IO `SyncClient`
/// plus HTTP `/api/prefs` preference synchronization with `canvas-server`.
@MainActor
final class CanvasSyncClient {
  private static let boardDeletedCloseCode = 4004
  nonisolated static let snapshotBinMime = "application/vnd.canvas.snapshot+lz4"
  /// 64 MiB frame ceiling matching Axum/tungstenite's default so large imported boards
  /// (>1 MB Foundation default `URLSessionWebSocketTask.maximumMessageSize`) hydrate cleanly.
  static let defaultMaxWebSocketMessageBytes = 64 * 1024 * 1024

  let boardId: String
  private weak var bridge: CanvasEngineBridge?
  private let serverBaseURLOverride: String?
  private let snapshotCache: BoardSnapshotCache?
  private let enableHttpSnapshotHydration: Bool
  private let maximumMessageSize: Int
  private let initialBackoffSec: Double
  private let maxBackoffSec: Double
  private let onBoardDeleted: (@MainActor (String) -> Void)?
  private var session: URLSession?
  private var task: URLSessionWebSocketTask?
  private var activeTaskId: ObjectIdentifier?
  private var startupTask: Task<Void, Never>?
  private var persistTask: Task<Void, Never>?
  private var reconnectTask: Task<Void, Never>?
  private var receiveTask: Task<Void, Never>?
  private var backoffSec: Double
  private var lastPersistedSeq: UInt64 = 0
  private var isSocketOpen = false
  private var hasReceivedValidMessage = false
  private var isStopped = false
  private var didNotifyBoardDeleted = false

  private(set) var connectAttemptCount: Int = 0
  private(set) var reconnectCount: Int = 0
  private(set) var scheduledBackoffsSec: [Double] = []
  private(set) var lastDisconnectError: String?
  private(set) var diskCacheHydrationCount: Int = 0
  private(set) var httpSnapshotFetchCount: Int = 0
  private(set) var httpSnapshotNotModifiedCount: Int = 0

  init(
    bridge: CanvasEngineBridge,
    serverBaseURL: String? = nil,
    snapshotCache: BoardSnapshotCache? = .shared,
    enableHttpSnapshotHydration: Bool = true,
    maximumMessageSize: Int = CanvasSyncClient.defaultMaxWebSocketMessageBytes,
    initialBackoffSec: Double = 0.5,
    maxBackoffSec: Double = 8.0,
    onBoardDeleted: (@MainActor (String) -> Void)? = nil
  ) {
    self.boardId = bridge.boardId
    self.bridge = bridge
    self.serverBaseURLOverride = serverBaseURL
    self.snapshotCache = snapshotCache
    self.enableHttpSnapshotHydration = enableHttpSnapshotHydration
    self.maximumMessageSize = max(maximumMessageSize, 1024)
    self.initialBackoffSec = max(initialBackoffSec, 0.01)
    self.maxBackoffSec = max(maxBackoffSec, self.initialBackoffSec)
    self.backoffSec = self.initialBackoffSec
    self.onBoardDeleted = onBoardDeleted
    let clientId = "ipad-\(UUID().uuidString.prefix(12).lowercased())"
    bridge.setClientIdentity(
      clientId: clientId,
      displayName: UIDevice.current.name,
      clientKind: "ipad"
    )

    let delegate = WebSocketSessionDelegate(
      onOpen: { [weak self] taskId in
        Task { @MainActor [weak self] in
          self?.handleDelegateOpen(taskId: taskId)
        }
      },
      onCloseCode: { [weak self] taskId, code in
        Task { @MainActor [weak self] in
          self?.handleDelegateCloseCode(taskId: taskId, closeCode: code)
        }
      },
      onHTTPStatus: { [weak self] taskId, status in
        Task { @MainActor [weak self] in
          self?.handleDelegateHTTPStatus(taskId: taskId, statusCode: status)
        }
      }
    )
    self.session = URLSession(configuration: .default, delegate: delegate, delegateQueue: nil)
  }

  nonisolated static func serverBaseString() -> String {
    let custom = UserDefaults.standard.string(forKey: "canvas_server_ws_url")?.trimmingCharacters(in: .whitespacesAndNewlines)
    let fallback = (Bundle.main.object(forInfoDictionaryKey: "CanvasDefaultWsURL") as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
    let base = custom?.isEmpty == false ? custom! : (fallback?.isEmpty == false ? fallback! : "ws://127.0.0.1:4511")
    return base.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
  }

  nonisolated static func wsBaseString() -> String {
    let base = serverBaseString()
    if base.hasPrefix("https://") {
      return "wss://" + base.dropFirst("https://".count)
    }
    if base.hasPrefix("http://") {
      return "ws://" + base.dropFirst("http://".count)
    }
    return base
  }

  nonisolated static func httpBaseString() -> String {
    let base = serverBaseString()
    if base.hasPrefix("wss://") {
      return "https://" + base.dropFirst("wss://".count)
    }
    if base.hasPrefix("ws://") {
      return "http://" + base.dropFirst("ws://".count)
    }
    return base
  }

  nonisolated static func prefsURL() -> URL? {
    URL(string: "\(httpBaseString())/api/prefs")
  }

  nonisolated static func fetchToolPrefsJson(session: URLSession = .shared) async -> String? {
    guard let url = prefsURL() else { return nil }
    var req = URLRequest(url: url)
    req.cachePolicy = .reloadIgnoringLocalCacheData
    req.timeoutInterval = 3.0
    do {
      let (data, resp) = try await session.data(for: req)
      guard let http = resp as? HTTPURLResponse, http.statusCode == 200 else { return nil }
      return String(data: data, encoding: .utf8)
    } catch {
      return nil
    }
  }

  func loadToolPrefsJson() async -> String? {
    guard let session else { return nil }
    return await Self.fetchToolPrefsJson(session: session)
  }

  func saveToolPrefsJson(_ json: String) async {
    guard let session, let url = Self.prefsURL(), let body = json.data(using: .utf8) else { return }
    var req = URLRequest(url: url)
    req.httpMethod = "PUT"
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.httpBody = body
    req.timeoutInterval = 3.0
    _ = try? await session.data(for: req)
  }

  func start() {
    guard session != nil else { return }
    isStopped = false
    if snapshotCache == nil && !enableHttpSnapshotHydration {
      connect()
      return
    }
    startupTask?.cancel()
    startupTask = Task { [weak self] in
      await self?.hydrateThenConnect()
    }
  }

  func stop() {
    if !didNotifyBoardDeleted {
      persistSnapshotImmediately()
    }
    isStopped = true
    isSocketOpen = false
    hasReceivedValidMessage = false
    activeTaskId = nil
    startupTask?.cancel()
    startupTask = nil
    persistTask?.cancel()
    persistTask = nil
    reconnectTask?.cancel()
    reconnectTask = nil
    receiveTask?.cancel()
    receiveTask = nil
    task?.cancel(with: .goingAway, reason: nil)
    task = nil
    session?.invalidateAndCancel()
    session = nil
  }

  func flushOutbox() {
    guard let bridge, let ws = task, isSocketOpen else { return }
    for raw in bridge.drainSyncOutbox() {
      ws.send(.string(raw)) { _ in }
    }
  }

  private static func normalizeWSBase(_ raw: String) -> String {
    let base = raw.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    if base.hasPrefix("https://") {
      return "wss://" + base.dropFirst("https://".count)
    }
    if base.hasPrefix("http://") {
      return "ws://" + base.dropFirst("http://".count)
    }
    return base
  }

  private static func normalizeHTTPBase(_ raw: String) -> String {
    let base = raw.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    if base.hasPrefix("wss://") {
      return "https://" + base.dropFirst("wss://".count)
    }
    if base.hasPrefix("ws://") {
      return "http://" + base.dropFirst("ws://".count)
    }
    return base
  }

  private static func looksLikeSyncEnvelope(_ text: String) -> Bool {
    let head = text.prefix(64)
    return head.contains("\"type\":") || head.contains("\"type\" :")
  }

  private func encodedBoardPathSegment(_ id: String) -> String {
    var allowed = CharacterSet.urlPathAllowed
    allowed.remove(charactersIn: "/")
    return id.addingPercentEncoding(withAllowedCharacters: allowed) ?? id
  }

  private func socketURL(boardId: String) -> URL? {
    let trimmed = serverBaseURLOverride.map(Self.normalizeWSBase) ?? Self.wsBaseString()
    return URL(string: "\(trimmed)/ws/board/\(encodedBoardPathSegment(boardId))")
  }

  private func snapshotHTTPURL(boardId: String) -> URL? {
    let trimmed = serverBaseURLOverride.map(Self.normalizeHTTPBase) ?? Self.httpBaseString()
    return URL(string: "\(trimmed)/api/snapshot/\(encodedBoardPathSegment(boardId))")
  }

  /// Production hydration pipeline:
  /// 1. Instant local disk cache (`BoardSnapshotCache`) off main thread (<30ms cold open, offline-ready).
  /// 2. Conditional HTTP `GET /api/snapshot/{id}` with `CANV1` (`postcard` + `lz4_flex`) and `ETag` `304`.
  /// 3. WebSocket delta stream sending `Hello { last_seen_seq: N }` (0-byte snapshot on WS!).
  private func hydrateThenConnect() async {
    guard !isStopped, !Task.isCancelled else { return }

    if let cache = snapshotCache, let cached = await cache.load(boardId: boardId) {
      guard !isStopped, !Task.isCancelled, let bridge else { return }
      if bridge.receiveSnapshotBin(cached) {
        diskCacheHydrationCount += 1
        lastPersistedSeq = bridge.lastSeenSeq()
      }
    }

    if enableHttpSnapshotHydration, let session, let url = snapshotHTTPURL(boardId: boardId) {
      var req = URLRequest(url: url)
      req.cachePolicy = .reloadIgnoringLocalCacheData
      req.timeoutInterval = 8.0
      req.setValue(Self.snapshotBinMime, forHTTPHeaderField: "Accept")
      if let seq = bridge?.lastSeenSeq(), seq > 0 {
        req.setValue("\"seq-\(seq)\"", forHTTPHeaderField: "If-None-Match")
      }
      do {
        let (data, resp) = try await session.data(for: req)
        guard !isStopped, !Task.isCancelled else { return }
        if let http = resp as? HTTPURLResponse {
          if http.statusCode == 404 {
            let ct = http.value(forHTTPHeaderField: "Content-Type")?.lowercased() ?? ""
            if ct.contains("application/json") {
              handleBoardDeletedSignal()
              return
            }
            // Older server without `/api/snapshot/{id}` route; fall through to WS.
          } else if http.statusCode == 304 {
            httpSnapshotNotModifiedCount += 1
          } else if http.statusCode == 200, !data.isEmpty, let bridge {
            if data.count >= 5, data[0] == 0x43, data[1] == 0x41, data[2] == 0x4E, data[3] == 0x56 {
              if bridge.receiveSnapshotBin(data) {
                httpSnapshotFetchCount += 1
                lastPersistedSeq = bridge.lastSeenSeq()
                if let cache = snapshotCache {
                  let id = boardId
                  Task.detached(priority: .utility) {
                    await cache.save(boardId: id, data: data)
                  }
                }
              }
            } else if let text = String(data: data, encoding: .utf8),
              bridge.receiveSyncMsg(text)
            {
              httpSnapshotFetchCount += 1
              schedulePersistSnapshot()
            }
          }
        }
      } catch {
        // Offline or transient HTTP failure; fall through to WS reconnect loop.
      }
    }

    guard !isStopped, !Task.isCancelled else { return }
    connect()
  }

  private func schedulePersistSnapshot() {
    guard snapshotCache != nil, !isStopped else { return }
    persistTask?.cancel()
    persistTask = Task { [weak self] in
      try? await Task.sleep(for: .seconds(2.0))
      guard !Task.isCancelled, let self, !self.isStopped else { return }
      self.persistSnapshotImmediately()
    }
  }

  private func persistSnapshotImmediately() {
    guard let cache = snapshotCache, let bridge else { return }
    let seq = bridge.lastSeenSeq()
    guard seq > 0, seq != lastPersistedSeq else { return }
    guard let bin = bridge.exportSnapshotBin() else { return }
    lastPersistedSeq = seq
    let id = boardId
    Task.detached(priority: .utility) {
      await cache.save(boardId: id, data: bin)
    }
  }

  private func connect() {
    guard !isStopped, let session, bridge != nil, let url = socketURL(boardId: boardId) else {
      return
    }
    connectAttemptCount += 1
    isSocketOpen = false
    hasReceivedValidMessage = false

    let ws = session.webSocketTask(with: url)
    ws.maximumMessageSize = maximumMessageSize
    task = ws
    activeTaskId = ObjectIdentifier(ws)
    ws.resume()

    receiveTask?.cancel()
    receiveTask = Task { [weak self] in
      await self?.receiveLoop(ws: ws)
    }
  }

  private func handleDelegateOpen(taskId: ObjectIdentifier) {
    guard !isStopped, taskId == activeTaskId, let bridge else { return }
    isSocketOpen = true
    bridge.syncConnected()
    flushOutbox()
  }

  private func receiveLoop(ws: URLSessionWebSocketTask) async {
    var disconnectError: Error?
    while !Task.isCancelled && !isStopped {
      do {
        let message = try await ws.receive()
        if case .string(let text) = message {
          let isSyncFrame = Self.looksLikeSyncEnvelope(text)
          if let bridge, isSyncFrame {
            if !hasReceivedValidMessage {
              hasReceivedValidMessage = true
              backoffSec = initialBackoffSec
              bridge.syncStatus = .online
            }
            if bridge.receiveSyncMsg(text) {
              bridge.refreshRemotePeers()
              bridge.onNeedsRedraw?()
              schedulePersistSnapshot()
            }
            flushOutbox()
          }
        }
      } catch {
        disconnectError = error
        break
      }
    }
    handleDisconnect(ws: ws, error: disconnectError)
  }

  private func handleDelegateCloseCode(taskId: ObjectIdentifier, closeCode: Int) {
    guard !isStopped, taskId == activeTaskId, closeCode == Self.boardDeletedCloseCode else {
      return
    }
    handleBoardDeletedSignal()
  }

  private func handleDelegateHTTPStatus(taskId: ObjectIdentifier, statusCode: Int) {
    guard !isStopped, taskId == activeTaskId, statusCode == 404 else { return }
    handleBoardDeletedSignal()
  }

  private func handleBoardDeletedSignal() {
    guard !didNotifyBoardDeleted else { return }
    didNotifyBoardDeleted = true
    isStopped = true
    isSocketOpen = false
    hasReceivedValidMessage = false
    activeTaskId = nil
    startupTask?.cancel()
    startupTask = nil
    persistTask?.cancel()
    persistTask = nil
    reconnectTask?.cancel()
    reconnectTask = nil
    receiveTask?.cancel()
    receiveTask = nil
    task?.cancel(with: .normalClosure, reason: nil)
    task = nil
    if let cache = snapshotCache {
      let id = boardId
      Task.detached(priority: .utility) {
        await cache.remove(boardId: id)
      }
    }
    bridge?.syncDisconnected()
    bridge?.syncStatus = .offline
    bridge?.remotePeers = []
    if let onBoardDeleted {
      onBoardDeleted(boardId)
    } else {
      bridge?.notifyBoardDeleted()
    }
  }

  private func handleDisconnect(ws: URLSessionWebSocketTask, error: Error? = nil) {
    guard !isStopped, task === ws else { return }
    if ws.closeCode.rawValue == Self.boardDeletedCloseCode
      || (ws.response as? HTTPURLResponse)?.statusCode == 404
    {
      handleBoardDeletedSignal()
      return
    }
    let wasOpen = isSocketOpen
    isSocketOpen = false
    hasReceivedValidMessage = false
    activeTaskId = nil
    task = nil
    lastDisconnectError = error?.localizedDescription
    if wasOpen {
      bridge?.syncDisconnected()
    }
    bridge?.syncStatus = .offline
    bridge?.remotePeers = []
    bridge?.onNeedsRedraw?()
    guard !isStopped else { return }
    let delay = backoffSec
    backoffSec = min(backoffSec * 2.0, maxBackoffSec)
    reconnectCount += 1
    scheduledBackoffsSec.append(delay)
    reconnectTask?.cancel()
    reconnectTask = Task { [weak self] in
      try? await Task.sleep(for: .seconds(delay))
      self?.connect()
    }
  }
}
