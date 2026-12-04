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

/// Pure wire-protocol helpers shared by `CanvasSyncClient` (delegates to canonical Rust `canvas-client`).
enum CanvasSyncProtocol {
  static let expiredCloseCode = 4001
  static let revokedCloseCode = 4003
  static let boardDeletedCloseCode = 4004

  static func isTerminalAuthCloseCode(_ code: Int) -> Bool {
    guard code >= 0, let u32 = UInt32(exactly: code) else { return false }
    let disposition = CanvasClientFFI.classifySyncCloseCode(u32)
    return disposition == 1 || disposition == 2
  }

  static func isTerminalAuthHTTPStatus(_ status: Int) -> Bool {
    guard status >= 0, let u32 = UInt32(exactly: status) else { return false }
    let disposition = CanvasClientFFI.classifySyncHttpStatus(u32)
    return disposition == 1 || disposition == 2
  }

  static func normalizeWSBase(_ raw: String) -> String {
    CanvasClientFFI.normalizeWsBase(raw)
  }

  static func normalizeHTTPBase(_ raw: String) -> String {
    CanvasClientFFI.normalizeHttpBase(raw)
  }

  static func looksLikeSyncEnvelope(_ text: String) -> Bool {
    CanvasClientFFI.looksLikeSyncEnvelope(text)
  }

  /// Extract non-empty board title from a server `{"type":"board_meta","title":"..."}` broadcast.
  static func extractBoardMetaTitle(_ raw: String) -> String? {
    CanvasClientFFI.extractBoardMetaTitle(raw)
  }
}
