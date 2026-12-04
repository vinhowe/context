import Foundation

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

/// Pure wire-protocol helpers shared by `CanvasSyncClient` (parity with Web `sync.ts`).
enum CanvasSyncProtocol {
  static let expiredCloseCode = 4001
  static let revokedCloseCode = 4003
  static let boardDeletedCloseCode = 4004

  static func isTerminalAuthCloseCode(_ code: Int) -> Bool {
    code == expiredCloseCode || code == revokedCloseCode
  }

  static func isTerminalAuthHTTPStatus(_ status: Int) -> Bool {
    status == 401 || status == 403
  }

  static func normalizeWSBase(_ raw: String) -> String {
    let base = raw.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    if base.hasPrefix("https://") {
      return "wss://" + base.dropFirst("https://".count)
    }
    if base.hasPrefix("http://") {
      return "ws://" + base.dropFirst("http://".count)
    }
    return base
  }

  static func normalizeHTTPBase(_ raw: String) -> String {
    let base = raw.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    if base.hasPrefix("wss://") {
      return "https://" + base.dropFirst("wss://".count)
    }
    if base.hasPrefix("ws://") {
      return "http://" + base.dropFirst("ws://".count)
    }
    return base
  }

  static func looksLikeSyncEnvelope(_ text: String) -> Bool {
    let head = text.prefix(64)
    return head.contains("\"type\":") || head.contains("\"type\" :")
  }

  /// Extract non-empty board title from a server `{"type":"board_meta","title":"..."}` broadcast.
  static func extractBoardMetaTitle(_ raw: String) -> String? {
    guard raw.contains("\"board_meta\""),
      let data = raw.data(using: .utf8),
      let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      (obj["type"] as? String) == "board_meta",
      let title = obj["title"] as? String
    else {
      return nil
    }
    let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : trimmed
  }
}
