import Foundation
import UIKit

private final class WebSocketSessionDelegate: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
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

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
    onOpen(ObjectIdentifier(webSocketTask))
  }

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
    onCloseCode(ObjectIdentifier(webSocketTask), closeCode.rawValue)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    if let http = task.response as? HTTPURLResponse { onHTTPStatus(ObjectIdentifier(task), http.statusCode) }
  }
}

private struct SyncFsmEffectWire: Decodable {
  let type: String
  let socket_gen: UInt64?
  let status: String?
  let delay_ms: UInt64?
  let close_code: UInt32?
  let reason: String?
}

enum SyncTerminalReason: Equatable {
  case deleted, expired, revoked, disposed
}

private struct ActiveSocket {
  let ws: URLSessionWebSocketTask
  let taskId: ObjectIdentifier
  let gen: UInt64
  let receiveTask: Task<Void, Never>
}

private enum SyncIoState {
  case idle(attempt: Int)
  case hydrating(task: Task<Void, Never>)
  case connecting(socket: ActiveSocket, attempt: Int)
  case live(socket: ActiveSocket, receivedValidMessage: Bool, attempt: Int)
  case backoff(task: Task<Void, Never>, attempt: Int)
  case terminal(reason: SyncTerminalReason)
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
  private var io: SyncIoState = .idle(attempt: 0)
  private var persistTask: Task<Void, Never>?

  private(set) var connectAttemptCount: Int = 0
  private(set) var reconnectCount: Int = 0
  private(set) var scheduledBackoffsSec: [Double] = []
  private(set) var lastDisconnectError: String?
  private(set) var terminalAuthCloseCode: Int?
  private(set) var diskCacheHydrationCount: Int = 0
  private(set) var httpSnapshotFetchCount: Int = 0
  private(set) var httpSnapshotNotModifiedCount: Int = 0

  var terminalReason: SyncTerminalReason? {
    if case .terminal(let reason) = io { return reason }
    return nil
  }

  private var currentAttempt: Int {
    switch io {
    case .idle(let attempt), .connecting(_, let attempt), .live(_, _, let attempt), .backoff(_, let attempt):
      return attempt
    case .hydrating, .terminal:
      return 0
    }
  }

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
    bridge.setClientIdentity(clientId: clientId, displayName: UIDevice.current.name, clientKind: "ipad")

    let delegate = WebSocketSessionDelegate(
      onOpen: { [weak self] id in Task { @MainActor [weak self] in self?.handleDelegateOpen(taskId: id) } },
      onCloseCode: { [weak self] id, code in Task { @MainActor [weak self] in self?.handleDelegateCloseCode(taskId: id, closeCode: code) } },
      onHTTPStatus: { [weak self] id, status in Task { @MainActor [weak self] in self?.handleDelegateHTTPStatus(taskId: id, statusCode: status) } }
    )
    self.session = URLSession(configuration: .default, delegate: delegate, delegateQueue: nil)
  }

  nonisolated static func serverBaseString() -> String {
    let custom = UserDefaults.standard.string(forKey: "canvas_server_ws_url")?.trimmingCharacters(in: .whitespacesAndNewlines)
    let fallback = (Bundle.main.object(forInfoDictionaryKey: "CanvasDefaultWsURL") as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
    let base = custom?.isEmpty == false ? custom! : (fallback?.isEmpty == false ? fallback! : "ws://127.0.0.1:4511")
    return base.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
  }

  nonisolated static func wsBaseString() -> String { CanvasSyncProtocol.normalizeWSBase(serverBaseString()) }
  nonisolated static func httpBaseString() -> String { CanvasSyncProtocol.normalizeHTTPBase(serverBaseString()) }
  nonisolated static func prefsURL() -> URL? { URL(string: "\(httpBaseString())/api/prefs") }

  nonisolated static func fetchToolPrefsJson(session: URLSession = .shared) async -> String? {
    guard let url = prefsURL() else { return nil }
    var req = URLRequest(url: url)
    req.cachePolicy = .reloadIgnoringLocalCacheData
    req.timeoutInterval = 3.0
    guard let (data, resp) = try? await session.data(for: req),
      let http = resp as? HTTPURLResponse, http.statusCode == 200
    else { return nil }
    return String(data: data, encoding: .utf8)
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
    guard session != nil, terminalReason == nil else { return }
    stepFsm(["type": "start"])
  }

  func stop() {
    if terminalReason == nil {
      stepFsm(["type": "stop", "current_seq": bridge?.lastSeenSeq() ?? 0])
      transitionIo(to: .terminal(reason: .disposed))
    }
    session?.invalidateAndCancel()
    session = nil
  }

  func flushOutbox() {
    guard let bridge, case .live(let sock, _, _) = io else { return }
    for raw in bridge.drainSyncOutbox() { sock.ws.send(.string(raw)) { _ in } }
  }

  @discardableResult
  private func transitionIo(to next: SyncIoState, preserveTaskId: ObjectIdentifier? = nil) -> Bool {
    if case .terminal = io {
      cleanupIo(next)
      return false
    }
    let prev = io
    io = next
    cleanupIo(prev, preserveTaskId: preserveTaskId)
    if case .terminal = next { persistTask?.cancel(); persistTask = nil }
    return true
  }

  private func cleanupIo(_ state: SyncIoState, preserveTaskId: ObjectIdentifier? = nil) {
    switch state {
    case .idle, .terminal:
      return
    case .hydrating(let task), .backoff(let task, _):
      task.cancel()
    case .connecting(let sock, _), .live(let sock, _, _):
      if sock.taskId != preserveTaskId {
        sock.receiveTask.cancel()
        sock.ws.cancel(with: .normalClosure, reason: nil)
      }
    }
  }

  private func activeSocketGen(matching taskId: ObjectIdentifier) -> UInt64? {
    switch io {
    case .connecting(let sock, _), .live(let sock, _, _):
      return sock.taskId == taskId ? sock.gen : nil
    case .idle, .hydrating, .backoff, .terminal:
      return nil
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
      guard terminalReason == nil else { return }
      transitionIo(to: .hydrating(task: Task<Void, Never> { [weak self] in await self?.hydrateThenNotifyFsm() }))
    case "open_socket":
      if let gen = fx.socket_gen, terminalReason == nil { openSocket(gen: gen) }
    case "close_socket":
      if let gen = fx.socket_gen { closeMatchingSocket(gen: gen) }
    case "bridge_sync_connected":
      bridge?.syncConnected()
    case "bridge_sync_disconnected":
      bridge?.syncDisconnected(); bridge?.remotePeers = []
    case "flush_outbox":
      flushOutbox()
    case "notify_status":
      bridge?.syncStatus = (fx.status == "online" || fx.status == "syncing") ? .online : .offline
    case "notify_remote_update":
      bridge?.refreshRemotePeers(); bridge?.onNeedsRedraw?()
    case "schedule_reconnect":
      if let delayMs = fx.delay_ms, terminalReason == nil { scheduleReconnect(delayMs: delayMs) }
    case "cancel_reconnect_timer":
      if case .backoff(_, let attempt) = io { transitionIo(to: .idle(attempt: attempt)) }
    case "schedule_persist":
      if let delayMs = fx.delay_ms, terminalReason == nil { schedulePersist(delayMs: delayMs) }
    case "cancel_persist_timer":
      persistTask?.cancel(); persistTask = nil
    case "persist_snapshot_now":
      persistSnapshotImmediately()
    case "remove_cached_snapshot":
      removeCachedSnapshot()
    case "notify_board_deleted":
      guard transitionIo(to: .terminal(reason: .deleted)) else { return }
      if let onBoardDeleted { onBoardDeleted(boardId) } else { bridge?.notifyBoardDeleted() }
    case "notify_auth_error":
      let reason: SyncTerminalReason = fx.reason == "revoked" ? .revoked : .expired
      guard transitionIo(to: .terminal(reason: reason)) else { return }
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
      guard !Task.isCancelled, case .hydrating = io, let bridge else { return }
      if bridge.receiveSnapshotBin(cached) {
        diskCacheHydrationCount += 1
        persistedSeq = bridge.lastSeenSeq()
      }
    }
    if enableHttpSnapshotHydration, let session, let url = snapshotHTTPURL(boardId: boardId) {
      if await fetchHttpSnapshot(session: session, url: url, persistedSeq: &persistedSeq) { return }
    }
    guard !Task.isCancelled, case .hydrating = io else { return }
    var ev: [String: Any] = ["type": "hydration_finished", "outcome": "ready", "current_seq": bridge?.lastSeenSeq() ?? 0]
    if let persistedSeq { ev["persisted_seq"] = persistedSeq }
    stepFsm(ev)
  }

  /// Returns `true` if hydration terminated early (cancelled or 404 board deleted).
  private func fetchHttpSnapshot(session: URLSession, url: URL, persistedSeq: inout UInt64?) async -> Bool {
    var req = URLRequest(url: url)
    req.cachePolicy = .reloadIgnoringLocalCacheData
    req.timeoutInterval = 8.0
    req.setValue(Self.snapshotBinMime, forHTTPHeaderField: "Accept")
    if let seq = bridge?.lastSeenSeq(), seq > 0 { req.setValue("\"seq-\(seq)\"", forHTTPHeaderField: "If-None-Match") }
    guard let (data, resp) = try? await session.data(for: req) else { return false }
    guard !Task.isCancelled, case .hydrating = io else { return true }
    guard let http = resp as? HTTPURLResponse else { return false }
    if http.statusCode == 404 {
      let ct = http.value(forHTTPHeaderField: "Content-Type")?.lowercased() ?? ""
      if ct.contains("application/json") {
        stepFsm(["type": "hydration_finished", "outcome": "deleted"])
        return true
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
    return false
  }

  private func scheduleReconnect(delayMs: UInt64) {
    let attempt = currentAttempt + 1
    reconnectCount += 1
    scheduledBackoffsSec.append(Double(delayMs) / 1000.0)
    let task = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(Int(delayMs)))
      guard !Task.isCancelled, let self, case .backoff(_, let current) = self.io, current == attempt else { return }
      self.io = .idle(attempt: attempt)
      self.stepFsm(["type": "reconnect_timer_fired"])
    }
    transitionIo(to: .backoff(task: task, attempt: attempt))
  }

  private func schedulePersist(delayMs: UInt64) {
    guard snapshotCache != nil else { return }
    persistTask?.cancel()
    persistTask = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(Int(delayMs)))
      guard !Task.isCancelled, let self, self.terminalReason == nil else { return }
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
    let attempt = currentAttempt
    guard transitionIo(to: .idle(attempt: attempt)) else { return }
    guard let session, bridge != nil, let url = socketURL(boardId: boardId) else {
      stepFsm(["type": "ws_construct_failed", "socket_gen": gen])
      return
    }
    connectAttemptCount += 1
    let ws = session.webSocketTask(with: url)
    ws.maximumMessageSize = maximumMessageSize
    let receiveTask = Task<Void, Never> { [weak self] in await self?.receiveLoop(ws: ws, gen: gen) }
    let socket = ActiveSocket(ws: ws, taskId: ObjectIdentifier(ws), gen: gen, receiveTask: receiveTask)
    guard transitionIo(to: .connecting(socket: socket, attempt: attempt)) else { return }
    ws.resume()
  }

  private func closeMatchingSocket(gen: UInt64) {
    switch io {
    case .connecting(let sock, let attempt), .live(let sock, _, let attempt):
      if sock.gen == gen { transitionIo(to: .idle(attempt: attempt)) }
    case .idle, .hydrating, .backoff, .terminal:
      return
    }
  }

  private func handleDelegateOpen(taskId: ObjectIdentifier) {
    guard case .connecting(let sock, let attempt) = io, sock.taskId == taskId else { return }
    transitionIo(to: .live(socket: sock, receivedValidMessage: false, attempt: attempt), preserveTaskId: sock.taskId)
    stepFsm(["type": "ws_opened", "socket_gen": sock.gen])
  }

  private func receiveLoop(ws: URLSessionWebSocketTask, gen: UInt64) async {
    var disconnectError: Error?
    while !Task.isCancelled {
      do {
        if case .string(let text) = try await ws.receive() { handleIncomingText(text, gen: gen) }
      } catch {
        disconnectError = error
        break
      }
    }
    guard activeSocketGen(matching: ObjectIdentifier(ws)) == gen else { return }
    lastDisconnectError = disconnectError?.localizedDescription
    var ev: [String: Any] = ["type": "ws_closed", "socket_gen": gen, "close_code": ws.closeCode.rawValue]
    if let httpStatus = (ws.response as? HTTPURLResponse)?.statusCode { ev["http_status"] = httpStatus }
    stepFsm(ev)
  }

  private func handleIncomingText(_ text: String, gen: UInt64) {
    if let title = CanvasSyncProtocol.extractBoardMetaTitle(text) {
      if let onBoardTitleChanged { onBoardTitleChanged(title) } else { bridge?.onBoardTitleChanged?(title) }
      return
    }
    guard let bridge, CanvasSyncProtocol.looksLikeSyncEnvelope(text) else { return }
    let changed = bridge.receiveSyncMsg(text)
    if case .live(let sock, _, _) = io, sock.gen == gen {
      io = .live(socket: sock, receivedValidMessage: true, attempt: 0)
    }
    stepFsm([
      "type": "ws_sync_frame_applied",
      "socket_gen": gen,
      "changed": changed,
      "current_seq": bridge.lastSeenSeq(),
      "pending_count": 0,
    ])
  }

  private func handleDelegateCloseCode(taskId: ObjectIdentifier, closeCode: Int) {
    guard let gen = activeSocketGen(matching: taskId) else { return }
    if closeCode == CanvasSyncProtocol.boardDeletedCloseCode || CanvasSyncProtocol.isTerminalAuthCloseCode(closeCode) {
      stepFsm(["type": "ws_closed", "socket_gen": gen, "close_code": closeCode])
    }
  }

  private func handleDelegateHTTPStatus(taskId: ObjectIdentifier, statusCode: Int) {
    guard let gen = activeSocketGen(matching: taskId) else { return }
    if statusCode == 404 || CanvasSyncProtocol.isTerminalAuthHTTPStatus(statusCode) {
      stepFsm(["type": "ws_closed", "socket_gen": gen, "http_status": statusCode])
    }
  }
}
