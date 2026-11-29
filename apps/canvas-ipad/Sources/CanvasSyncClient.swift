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

  var clientKindSymbol: String {
    switch client_kind {
    case "ipad": return "ipad"
    case "desktop": return "laptopcomputer"
    case "agent": return "cpu"
    case "guest": return "person"
    default: return "globe"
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
  private let onCloseCode: @Sendable (ObjectIdentifier, Int) -> Void
  private let onHTTPStatus: @Sendable (ObjectIdentifier, Int) -> Void

  init(
    onCloseCode: @escaping @Sendable (ObjectIdentifier, Int) -> Void,
    onHTTPStatus: @escaping @Sendable (ObjectIdentifier, Int) -> Void
  ) {
    self.onCloseCode = onCloseCode
    self.onHTTPStatus = onHTTPStatus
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

  let boardId: String
  private weak var bridge: CanvasEngineBridge?
  private let onBoardDeleted: (@MainActor (String) -> Void)?
  private var session: URLSession?
  private var task: URLSessionWebSocketTask?
  private var activeTaskId: ObjectIdentifier?
  private var reconnectTask: Task<Void, Never>?
  private var receiveTask: Task<Void, Never>?
  private var backoffSec: Double = 0.5
  private var isStopped = false
  private var didNotifyBoardDeleted = false

  init(bridge: CanvasEngineBridge, onBoardDeleted: (@MainActor (String) -> Void)? = nil) {
    self.boardId = bridge.boardId
    self.bridge = bridge
    self.onBoardDeleted = onBoardDeleted
    let clientId = "ipad-\(UUID().uuidString.prefix(12).lowercased())"
    bridge.setClientIdentity(
      clientId: clientId,
      displayName: UIDevice.current.name,
      clientKind: "ipad"
    )

    let delegate = WebSocketSessionDelegate(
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
    let custom = UserDefaults.standard.string(forKey: "canvas_server_ws_url")?
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let base = (custom?.isEmpty == false ? custom! : "wss://neutron.tailnet.ts.net:6175")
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
    connect()
  }

  func stop() {
    isStopped = true
    activeTaskId = nil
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
    guard let bridge, let ws = task else { return }
    for raw in bridge.drainSyncOutbox() {
      ws.send(.string(raw)) { _ in }
    }
  }

  private func socketURL(boardId: String) -> URL? {
    let trimmed = Self.wsBaseString()
    var allowed = CharacterSet.urlPathAllowed
    allowed.remove(charactersIn: "/")
    let encoded = boardId.addingPercentEncoding(withAllowedCharacters: allowed) ?? boardId
    return URL(string: "\(trimmed)/ws/board/\(encoded)")
  }

  private func connect() {
    guard !isStopped, let session, let bridge, let url = socketURL(boardId: boardId) else {
      return
    }
    let ws = session.webSocketTask(with: url)
    task = ws
    activeTaskId = ObjectIdentifier(ws)
    ws.resume()
    backoffSec = 0.5
    bridge.syncConnected()
    bridge.syncStatus = .online
    flushOutbox()

    receiveTask?.cancel()
    receiveTask = Task { [weak self] in
      await self?.receiveLoop(ws: ws)
    }
  }

  private func receiveLoop(ws: URLSessionWebSocketTask) async {
    while !Task.isCancelled && !isStopped {
      do {
        let message = try await ws.receive()
        if case .string(let text) = message {
          if let bridge, bridge.receiveSyncMsg(text) {
            bridge.refreshRemotePeers()
            bridge.onNeedsRedraw?()
          }
          flushOutbox()
        }
      } catch {
        break
      }
    }
    handleDisconnect(ws: ws)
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
    activeTaskId = nil
    reconnectTask?.cancel()
    reconnectTask = nil
    receiveTask?.cancel()
    receiveTask = nil
    task?.cancel(with: .normalClosure, reason: nil)
    task = nil
    bridge?.syncDisconnected()
    bridge?.syncStatus = .offline
    bridge?.remotePeers = []
    if let onBoardDeleted {
      onBoardDeleted(boardId)
    } else {
      bridge?.notifyBoardDeleted()
    }
  }

  private func handleDisconnect(ws: URLSessionWebSocketTask) {
    guard !isStopped, task === ws else { return }
    if ws.closeCode.rawValue == Self.boardDeletedCloseCode
      || (ws.response as? HTTPURLResponse)?.statusCode == 404
    {
      handleBoardDeletedSignal()
      return
    }
    task = nil
    bridge?.syncDisconnected()
    bridge?.syncStatus = .offline
    bridge?.remotePeers = []
    bridge?.onNeedsRedraw?()
    guard !isStopped else { return }
    let delay = backoffSec
    backoffSec = min(backoffSec * 2.0, 8.0)
    reconnectTask?.cancel()
    reconnectTask = Task { [weak self] in
      try? await Task.sleep(for: .seconds(delay))
      self?.connect()
    }
  }
}
