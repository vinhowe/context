import Foundation
import UIKit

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

private struct SyncFsmEffectWire: Decodable {
  let type: String
  let socket_gen: UInt64?
  let status: String?
  let delay_ms: UInt64?
  let close_code: UInt32?
}

/// Thin native `URLSessionWebSocketTask` adapter executing Rust's sans-IO `SyncTransportFsm`
/// plus HTTP `/api/prefs` preference synchronization with `canvas-server`.
@MainActor
final class CanvasSyncClient {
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
  private let onBoardDeleted: (@MainActor (String) -> Void)?
  private let onBoardTitleChanged: (@MainActor (String) -> Void)?
  private var fsmJson: String
  private var session: URLSession?
  private var task: URLSessionWebSocketTask?
  private var activeTaskId: ObjectIdentifier?
  private var activeSocketGen: UInt64 = 0
  private var isSocketOpen = false
  private var startupTask: Task<Void, Never>?
  private var persistTask: Task<Void, Never>?
  private var reconnectTask: Task<Void, Never>?
  private var receiveTask: Task<Void, Never>?

  private(set) var connectAttemptCount: Int = 0
  private(set) var reconnectCount: Int = 0
  private(set) var scheduledBackoffsSec: [Double] = []
  private(set) var lastDisconnectError: String?
  private(set) var terminalAuthCloseCode: Int?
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
    onBoardDeleted: (@MainActor (String) -> Void)? = nil,
    onBoardTitleChanged: (@MainActor (String) -> Void)? = nil
  ) {
    self.boardId = bridge.boardId
    self.bridge = bridge
    self.serverBaseURLOverride = serverBaseURL
    self.snapshotCache = snapshotCache
    self.enableHttpSnapshotHydration = enableHttpSnapshotHydration
    self.maximumMessageSize = max(maximumMessageSize, 1024)
    self.onBoardDeleted = onBoardDeleted
    self.onBoardTitleChanged = onBoardTitleChanged

    let initMs = max(UInt64((initialBackoffSec * 1000.0).rounded()), 10)
    let maxMs = max(UInt64((maxBackoffSec * 1000.0).rounded()), initMs)
    let canHydrate = snapshotCache != nil || enableHttpSnapshotHydration
    let cfg = "{\"is_guest\":false,\"can_hydrate\":\(canHydrate),\"initial_backoff_ms\":\(initMs),\"max_backoff_ms\":\(maxMs)}"
    self.fsmJson = CanvasClientFFI.staticCallRaw("sync_fsm_init", ["config_json": cfg]) ?? "{}"

    let clientId = "ipad-\(UUID().uuidString.prefix(12).lowercased())"
    bridge.setClientIdentity(
      clientId: clientId,
      displayName: UIDevice.current.name,
      clientKind: "ipad"
    )

    let delegate = WebSocketSessionDelegate(
      onOpen: { [weak self] taskId in
        Task { @MainActor [weak self] in self?.handleDelegateOpen(taskId: taskId) }
      },
      onCloseCode: { [weak self] taskId, code in
        Task { @MainActor [weak self] in self?.handleDelegateCloseCode(taskId: taskId, closeCode: code) }
      },
      onHTTPStatus: { [weak self] taskId, status in
        Task { @MainActor [weak self] in self?.handleDelegateHTTPStatus(taskId: taskId, statusCode: status) }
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
    CanvasSyncProtocol.normalizeWSBase(serverBaseString())
  }

  nonisolated static func httpBaseString() -> String {
    CanvasSyncProtocol.normalizeHTTPBase(serverBaseString())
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
    stepFsm(["type": "start"])
  }

  func stop() {
    stepFsm(["type": "stop", "current_seq": bridge?.lastSeenSeq() ?? 0])
    startupTask?.cancel(); startupTask = nil
    receiveTask?.cancel(); receiveTask = nil
    session?.invalidateAndCancel()
    session = nil
  }

  func flushOutbox() {
    guard let bridge, let ws = task, isSocketOpen else { return }
    for raw in bridge.drainSyncOutbox() {
      ws.send(.string(raw)) { _ in }
    }
  }

  private func stepFsm(_ event: [String: Any]) {
    guard let evData = try? JSONSerialization.data(withJSONObject: event),
      let evJson = String(data: evData, encoding: .utf8)
    else { return }
    let outRaw = CanvasClientFFI.staticCallRaw("sync_fsm_step", ["state_json": fsmJson, "event_json": evJson]) ?? "{}"
    guard let outData = outRaw.data(using: .utf8),
      let root = try? JSONSerialization.jsonObject(with: outData) as? [String: Any]
    else { return }
    if let stateObj = root["state"], !(stateObj is NSNull),
      let stateData = try? JSONSerialization.data(withJSONObject: stateObj),
      let nextState = String(data: stateData, encoding: .utf8)
    {
      fsmJson = nextState
    }
    guard let fxArray = root["effects"],
      let fxData = try? JSONSerialization.data(withJSONObject: fxArray),
      let effects = try? JSONDecoder().decode([SyncFsmEffectWire].self, from: fxData)
    else { return }
    for fx in effects { applyEffect(fx) }
  }

  private func applyEffect(_ fx: SyncFsmEffectWire) {
    switch fx.type {
    case "start_hydration":
      startupTask?.cancel()
      startupTask = Task { [weak self] in await self?.hydrateThenNotifyFsm() }
    case "open_socket":
      if let gen = fx.socket_gen { openSocket(gen: gen) }
    case "close_socket":
      if let gen = fx.socket_gen, gen == activeSocketGen { closeActiveSocket() }
    case "bridge_sync_connected":
      bridge?.syncConnected()
    case "bridge_sync_disconnected":
      bridge?.syncDisconnected()
      bridge?.remotePeers = []
    case "flush_outbox":
      flushOutbox()
    case "notify_status":
      bridge?.syncStatus = (fx.status == "online" || fx.status == "syncing") ? .online : .offline
    case "notify_remote_update":
      bridge?.refreshRemotePeers()
      bridge?.onNeedsRedraw?()
    case "schedule_reconnect":
      if let delayMs = fx.delay_ms { scheduleReconnect(delayMs: delayMs) }
    case "cancel_reconnect_timer":
      reconnectTask?.cancel(); reconnectTask = nil
    case "schedule_persist":
      if let delayMs = fx.delay_ms { schedulePersist(delayMs: delayMs) }
    case "cancel_persist_timer":
      persistTask?.cancel(); persistTask = nil
    case "persist_snapshot_now":
      persistSnapshotImmediately()
    case "remove_cached_snapshot":
      removeCachedSnapshot()
    case "notify_board_deleted":
      startupTask?.cancel(); startupTask = nil
      if let onBoardDeleted { onBoardDeleted(boardId) } else { bridge?.notifyBoardDeleted() }
    case "notify_auth_error":
      startupTask?.cancel(); startupTask = nil
      terminalAuthCloseCode = fx.close_code.map(Int.init)
    default:
      break
    }
  }

  private func encodedBoardPathSegment(_ id: String) -> String {
    var allowed = CharacterSet.urlPathAllowed
    allowed.remove(charactersIn: "/")
    return id.addingPercentEncoding(withAllowedCharacters: allowed) ?? id
  }

  private func socketURL(boardId: String) -> URL? {
    let trimmed = serverBaseURLOverride.map(CanvasSyncProtocol.normalizeWSBase) ?? Self.wsBaseString()
    return URL(string: "\(trimmed)/ws/board/\(encodedBoardPathSegment(boardId))")
  }

  private func snapshotHTTPURL(boardId: String) -> URL? {
    let trimmed = serverBaseURLOverride.map(CanvasSyncProtocol.normalizeHTTPBase) ?? Self.httpBaseString()
    return URL(string: "\(trimmed)/api/snapshot/\(encodedBoardPathSegment(boardId))")
  }

  private func hydrateThenNotifyFsm() async {
    var persistedSeq: UInt64? = nil
    if let cache = snapshotCache, let cached = await cache.load(boardId: boardId) {
      guard !Task.isCancelled, let bridge else { return }
      if bridge.receiveSnapshotBin(cached) {
        diskCacheHydrationCount += 1
        persistedSeq = bridge.lastSeenSeq()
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
        guard !Task.isCancelled else { return }
        if let http = resp as? HTTPURLResponse {
          if http.statusCode == 404 {
            let ct = http.value(forHTTPHeaderField: "Content-Type")?.lowercased() ?? ""
            if ct.contains("application/json") {
              stepFsm(["type": "hydration_finished", "outcome": "deleted"])
              return
            }
          } else if http.statusCode == 304 {
            httpSnapshotNotModifiedCount += 1
          } else if http.statusCode == 200, !data.isEmpty, let bridge {
            if data.count >= 5, data[0] == 0x43, data[1] == 0x41, data[2] == 0x4E, data[3] == 0x56 {
              if bridge.receiveSnapshotBin(data) {
                httpSnapshotFetchCount += 1
                persistedSeq = bridge.lastSeenSeq()
                if let cache = snapshotCache {
                  let id = boardId
                  Task.detached(priority: .utility) { await cache.save(boardId: id, data: data) }
                }
              }
            } else if let text = String(data: data, encoding: .utf8), bridge.receiveSyncMsg(text) {
              httpSnapshotFetchCount += 1
            }
          }
        }
      } catch {
        // Offline or transient HTTP failure; fall through to WS reconnect loop.
      }
    }

    guard !Task.isCancelled else { return }
    var ev: [String: Any] = [
      "type": "hydration_finished",
      "outcome": "ready",
      "current_seq": bridge?.lastSeenSeq() ?? 0,
    ]
    if let persistedSeq { ev["persisted_seq"] = persistedSeq }
    stepFsm(ev)
  }

  private func scheduleReconnect(delayMs: UInt64) {
    let delaySec = Double(delayMs) / 1000.0
    reconnectCount += 1
    scheduledBackoffsSec.append(delaySec)
    reconnectTask?.cancel()
    reconnectTask = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(Int(delayMs)))
      guard !Task.isCancelled else { return }
      self?.stepFsm(["type": "reconnect_timer_fired"])
    }
  }

  private func schedulePersist(delayMs: UInt64) {
    guard snapshotCache != nil else { return }
    persistTask?.cancel()
    persistTask = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(Int(delayMs)))
      guard !Task.isCancelled, let self else { return }
      self.stepFsm(["type": "persist_timer_fired", "current_seq": self.bridge?.lastSeenSeq() ?? 0])
    }
  }

  private func persistSnapshotImmediately() {
    guard let cache = snapshotCache, let bridge else { return }
    let seq = bridge.lastSeenSeq()
    guard seq > 0, let bin = bridge.exportSnapshotBin() else { return }
    stepFsm(["type": "persist_completed", "seq": seq])
    let id = boardId
    Task.detached(priority: .utility) { await cache.save(boardId: id, data: bin) }
  }

  private func removeCachedSnapshot() {
    guard let cache = snapshotCache else { return }
    let id = boardId
    Task.detached(priority: .utility) { await cache.remove(boardId: id) }
  }

  private func openSocket(gen: UInt64) {
    guard let session, bridge != nil, let url = socketURL(boardId: boardId) else {
      stepFsm(["type": "ws_construct_failed", "socket_gen": gen])
      return
    }
    closeActiveSocket()
    connectAttemptCount += 1
    let ws = session.webSocketTask(with: url)
    ws.maximumMessageSize = maximumMessageSize
    task = ws
    activeTaskId = ObjectIdentifier(ws)
    activeSocketGen = gen
    isSocketOpen = false
    ws.resume()
    receiveTask = Task { [weak self] in await self?.receiveLoop(ws: ws, gen: gen) }
  }

  private func closeActiveSocket() {
    isSocketOpen = false
    activeTaskId = nil
    receiveTask?.cancel(); receiveTask = nil
    task?.cancel(with: .normalClosure, reason: nil)
    task = nil
  }

  private func handleDelegateOpen(taskId: ObjectIdentifier) {
    guard taskId == activeTaskId else { return }
    isSocketOpen = true
    stepFsm(["type": "ws_opened", "socket_gen": activeSocketGen])
  }

  private func receiveLoop(ws: URLSessionWebSocketTask, gen: UInt64) async {
    var disconnectError: Error?
    while !Task.isCancelled {
      do {
        let message = try await ws.receive()
        if case .string(let text) = message {
          if let title = CanvasSyncProtocol.extractBoardMetaTitle(text) {
            if let onBoardTitleChanged { onBoardTitleChanged(title) } else { bridge?.onBoardTitleChanged?(title) }
            continue
          }
          if let bridge, CanvasSyncProtocol.looksLikeSyncEnvelope(text) {
            let changed = bridge.receiveSyncMsg(text)
            stepFsm([
              "type": "ws_sync_frame_applied",
              "socket_gen": gen,
              "changed": changed,
              "current_seq": bridge.lastSeenSeq(),
              "pending_count": 0,
            ])
          }
        }
      } catch {
        disconnectError = error
        break
      }
    }
    guard activeSocketGen == gen, task === ws else { return }
    lastDisconnectError = disconnectError?.localizedDescription
    var ev: [String: Any] = ["type": "ws_closed", "socket_gen": gen, "close_code": ws.closeCode.rawValue]
    if let httpStatus = (ws.response as? HTTPURLResponse)?.statusCode { ev["http_status"] = httpStatus }
    stepFsm(ev)
  }

  private func handleDelegateCloseCode(taskId: ObjectIdentifier, closeCode: Int) {
    guard taskId == activeTaskId else { return }
    if closeCode == CanvasSyncProtocol.boardDeletedCloseCode || CanvasSyncProtocol.isTerminalAuthCloseCode(closeCode) {
      stepFsm(["type": "ws_closed", "socket_gen": activeSocketGen, "close_code": closeCode])
    }
  }

  private func handleDelegateHTTPStatus(taskId: ObjectIdentifier, statusCode: Int) {
    guard taskId == activeTaskId else { return }
    if statusCode == 404 || CanvasSyncProtocol.isTerminalAuthHTTPStatus(statusCode) {
      stepFsm(["type": "ws_closed", "socket_gen": activeSocketGen, "http_status": statusCode])
    }
  }
}
