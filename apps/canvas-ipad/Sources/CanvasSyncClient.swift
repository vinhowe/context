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

/// Thin native `URLSessionWebSocketTask` transport driving Rust's sans-IO `SyncClient`
/// plus HTTP `/api/prefs` preference synchronization with `canvas-server`.
@MainActor
final class CanvasSyncClient {
  private weak var bridge: CanvasEngineBridge?
  private let session = URLSession(configuration: .default)
  private var task: URLSessionWebSocketTask?
  private var reconnectTask: Task<Void, Never>?
  private var receiveTask: Task<Void, Never>?
  private var backoffSec: Double = 0.5
  private var isStopped = false

  init(bridge: CanvasEngineBridge) {
    self.bridge = bridge
    let clientId = "ipad-\(UUID().uuidString.prefix(12).lowercased())"
    bridge.setClientIdentity(
      clientId: clientId,
      displayName: UIDevice.current.name,
      clientKind: "ipad"
    )
  }

  static func serverBaseString() -> String {
    let custom = UserDefaults.standard.string(forKey: "canvas_server_ws_url")
    let base = custom ?? "wss://neutron.tailnet.ts.net:6175"
    return base.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
  }

  static func prefsURL() -> URL? {
    let base = serverBaseString()
    let httpBase: String
    if base.hasPrefix("wss://") {
      httpBase = "https://" + base.dropFirst("wss://".count)
    } else if base.hasPrefix("ws://") {
      httpBase = "http://" + base.dropFirst("ws://".count)
    } else {
      httpBase = base
    }
    return URL(string: "\(httpBase)/api/prefs")
  }

  func loadToolPrefsJson() async -> String? {
    guard let url = Self.prefsURL() else { return nil }
    var req = URLRequest(url: url)
    req.timeoutInterval = 3.0
    do {
      let (data, resp) = try await session.data(for: req)
      guard let http = resp as? HTTPURLResponse, http.statusCode == 200 else { return nil }
      return String(data: data, encoding: .utf8)
    } catch {
      return nil
    }
  }

  func saveToolPrefsJson(_ json: String) async {
    guard let url = Self.prefsURL(), let body = json.data(using: .utf8) else { return }
    var req = URLRequest(url: url)
    req.httpMethod = "PUT"
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.httpBody = body
    req.timeoutInterval = 3.0
    _ = try? await session.data(for: req)
  }

  func start() {
    isStopped = false
    connect()
  }

  func stop() {
    isStopped = true
    reconnectTask?.cancel()
    receiveTask?.cancel()
    task?.cancel(with: .goingAway, reason: nil)
    task = nil
  }

  func flushOutbox() {
    guard let bridge, let ws = task else { return }
    for raw in bridge.drainSyncOutbox() {
      ws.send(.string(raw)) { _ in }
    }
  }

  private func socketURL(boardId: String) -> URL? {
    let trimmed = Self.serverBaseString()
    let encoded = boardId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? boardId
    return URL(string: "\(trimmed)/ws/board/\(encoded)")
  }

  private func connect() {
    guard !isStopped, let bridge, let url = socketURL(boardId: bridge.boardId) else { return }
    let ws = session.webSocketTask(with: url)
    task = ws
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

  private func handleDisconnect(ws: URLSessionWebSocketTask) {
    guard task === ws else { return }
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
